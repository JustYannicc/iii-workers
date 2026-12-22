import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";

import { Schema } from "effect";
import { databaseInMemory } from "iii-effect-adapters/testing/database";
import type { Route } from "pool-routing";
import { test } from "vitest";
import { WebSocket } from "ws";

import { parseInference } from "../src/team/request.ts";
import { teamDoor } from "../src/team/transport.ts";
import { fixture, route } from "./team-dispatch-fixture.ts";
import { inbox } from "./team-door-fixture.ts";

const absent = {
  ...route,
  connected: false,
  healthy: false,
  windows: [],
  observedAt: 0,
};
const slow = { ...absent, connected: true };
const empty = {
  ...route,
  windows: route.windows.map((w) => ({ ...w, remaining: 0 })),
};
const peer = {
  ...route,
  account: "two",
  windows: route.windows.map((w) => ({ ...w, bucket: "peer" })),
};
const unavailable = {
  status: 503,
  code: "inventory_unavailable",
  retryAfterSeconds: 5,
};
const input = () => {
  const value = parseInference(
    "/v1/responses",
    Buffer.from(JSON.stringify({ model: route.model })),
    false
  );
  assert.ok(value);
  return value;
};

const submit = async (f: ReturnType<typeof fixture>) => {
  const signal = AbortSignal.timeout(5000);
  const session = await f.authorize(randomUUID(), signal);
  return await session.dispatch(input(), {
    signal,
    write: async () => {
      await Promise.resolve();
    },
  });
};

const withDenials = async (
  inventory: () => readonly Route[],
  blocked?: () => readonly Route[]
) => {
  const database = databaseInMemory();
  try {
    database.main.exec("CREATE TABLE deliveries (entry TEXT)");
    const f = fixture(
      undefined,
      { kind: "inventory", database },
      {
        fresh: () => true,
        inventory,
        ...(blocked && { blocked }),
      }
    );
    const result = await submit(f);
    assert.equal(await f.holds(), 0);
    return { result, calls: f.calls };
  } finally {
    database.main.close();
  }
};

test.each(
  [
    [absent],
    [slow],
    [
      {
        ...route,
        windows: route.windows.map((w) => ({
          ...w,
          resetAt: w.observedAt + w.periodMs + 1000,
        })),
      },
    ],
    [empty, { ...slow, account: "two" }],
    [{ ...route, observedAt: route.observedAt - 60_001 }],
  ].map((rows) => ({ rows }))
)(
  "unreadable inventory without a usable alternative fails before dispatch",
  async ({ rows }) => {
    const { result, calls } = await withDenials(() => rows);
    assert.deepEqual(result, unavailable);
    assert.equal(calls.includes("proxy"), false);
    assert.equal(calls.includes("failed"), true);
  }
);

test("a healthy peer wins, a held peer cannot prove exhaustion and a confirmed shortfall stays capacity", async () => {
  const live = await withDenials(() => [absent, peer]);
  assert.equal(live.result, undefined);
  assert.equal(live.calls.filter((v) => v === "proxy").length, 1);
  const held = await withDenials(
    () => [empty, peer],
    () => [peer]
  );
  assert.deepEqual(held.result, unavailable);
  const depleted = await withDenials(() => [empty]);
  assert.deepEqual(depleted.result, {
    status: 429,
    code: "capacity",
    retryAfterSeconds: 60,
  });
  assert.equal(depleted.calls.includes("denied"), true);
});

test("a hold arriving after reservation releases it before the inventory answer", async () => {
  let reads = 0;
  const { result, calls } = await withDenials(
    () => [route],
    () => {
      reads += 1;
      return reads === 1 ? [] : [route];
    }
  );
  assert.deepEqual(result, unavailable);
  assert.deepEqual(calls.slice(-2), ["never_dispatched", "failed"]);
  assert.equal(calls.includes("proxy"), false);
});

test.each([3, 4])(
  "an unreadable alternative on read %i after throttling keeps the original delay",
  async (failAt) => {
    let reads = 0;
    // The terminal throttle write requires a database transaction.
    const database = databaseInMemory();
    try {
      database.main.exec("CREATE TABLE deliveries (entry TEXT)");
      const retry = fixture(
        undefined,
        { kind: "throttle", database },
        {
          fresh: () => true,
          inventory: () => {
            reads += 1;
            if (reads <= 2) {
              return [route];
            }
            return [route, reads < failAt ? peer : { ...slow, account: "two" }];
          },
          response: () =>
            new Response(null, {
              status: 429,
              headers: { "retry-after": "17" },
            }),
        }
      );
      assert.deepEqual(await submit(retry), {
        status: 429,
        code: "capacity",
        retryAfterSeconds: 17,
      });
      assert.equal(retry.calls.filter((v) => v === "proxy").length, 1);
      assert.equal(await retry.holds(), 0);
      const entries = database.main
        .prepare("SELECT entry FROM deliveries ORDER BY rowid")
        .all()
        .map((row) => row.entry);
      assert.deepEqual(
        entries,
        failAt === 3
          ? ["reselecting", "throttled"]
          : ["reselecting", "retried", "failed"]
      );
    } finally {
      database.main.close();
    }
  }
);

const unexpected = (): never => {
  throw new Error("Unexpected control route");
};

test("the team HTTP and WebSocket doors carry only the settled inventory refusal", async () => {
  const database = databaseInMemory();
  database.main.exec("CREATE TABLE deliveries (entry TEXT)");
  const f = fixture(undefined, { kind: "denial", database });
  const door = teamDoor({
    authorize: f.authorize,
    access: unexpected,
    console: unexpected,
    health: unexpected,
    totalMs: 5000,
  });
  try {
    door.server.listen(0, "127.0.0.1");
    await once(door.server, "listening");
    const address = Schema.decodeUnknownSync(
      Schema.Struct({ port: Schema.Int })
    )(door.server.address());
    const host = `127.0.0.1:${address.port}/v1/responses`;
    const headers = {
      authorization: `Bearer ${randomUUID()}`,
      "content-type": "application/json",
    };
    const result = await fetch(`http://${host}`, {
      method: "POST",
      headers,
      body: JSON.stringify({ model: route.model }),
    });
    const error = { code: unavailable.code, message: unavailable.code };
    assert.equal(result.status, 503);
    assert.equal(result.headers.get("retry-after"), "5");
    assert.deepEqual(await result.json(), { error });
    const ws = new WebSocket(`ws://${host}`, { headers });
    const frames = inbox(ws);
    await once(ws, "open");
    ws.send(JSON.stringify({ type: "response.create", model: route.model }));
    assert.deepEqual(JSON.parse(await frames.next()), {
      type: "error",
      status: 503,
      error,
    });
    ws.close();
    await once(ws, "close");
    assert.equal(f.calls.includes("proxy"), false);
    assert.equal(f.calls.filter((v) => v === "failed").length, 2);
    assert.equal(await f.holds(), 0);
  } finally {
    door.close();
    database.main.close();
  }
});
