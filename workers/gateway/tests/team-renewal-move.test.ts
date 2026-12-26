// The team door's side of a renewal that starts between choice and send:
// answers, streams, sockets and several requests on one list.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";

import { Schema } from "effect";
import { databaseInMemory } from "iii-effect-adapters/testing/database";
import { onTestFinished, test } from "vitest";
import { WebSocket } from "ws";

import type { Exclusion } from "../src/routing/types.ts";
import { parseInference } from "../src/team/request.ts";
import { teamDoor } from "../src/team/transport.ts";
import { fixture, route } from "./team-dispatch-fixture.ts";
import { inbox } from "./team-door-fixture.ts";

const renewing: Exclusion = { provider: "*", account: "one", renewing: true };
const account = (name: string, maxStreams: number, remaining = 10) => ({
  ...route,
  account: name,
  maxStreams,
  windows: route.windows.map((w) => ({ ...w, bucket: name, remaining })),
});
const event = {
  type: "response.completed",
  response: { id: "r", usage: { input_tokens: 1, output_tokens: 2 } },
};
const unexpected = (): never => {
  throw new Error("Unexpected control route");
};

test("a stream and a socket turn are served by the other account, sent once", async () => {
  const sent: string[] = [];
  let checked = 0;
  let locked = false;
  const f = fixture(undefined, undefined, {
    fresh: () => true,
    inventory: () => [account("one", 1, 10), account("two", 1, 5)],
    blocked: () => (locked ? [renewing] : []),
    beforeCheck: async () => {
      // Every request's first check is the first to see the lock.
      checked += 1;
      locked = true;
      await Promise.resolve();
    },
    dispatch: async (ticket) => {
      sent.push(ticket.account);
      locked = false;
      return await Promise.resolve(
        new Response(`data: ${JSON.stringify(event)}\n\n`, {
          headers: { "content-type": "text/event-stream" },
        })
      );
    },
  });
  const door = teamDoor({
    authorize: f.authorize,
    access: unexpected,
    console: unexpected,
    health: unexpected,
    totalMs: 5000,
  });
  onTestFinished(() => {
    door.close();
  });
  door.server.listen(0, "127.0.0.1");
  await once(door.server, "listening");
  const { port } = Schema.decodeUnknownSync(
    Schema.Struct({ port: Schema.Int })
  )(door.server.address());
  const host = `127.0.0.1:${port}/v1/responses`;
  const headers = {
    authorization: `Bearer ${randomUUID()}`,
    "content-type": "application/json",
  };
  const answer = await fetch(`http://${host}`, {
    method: "POST",
    headers,
    body: JSON.stringify({ model: route.model, stream: true }),
  });
  assert.equal(answer.status, 200);
  const streamed = await answer.text();
  assert.ok(streamed.includes("response.completed"));
  assert.deepEqual(sent, ["two"]);
  const ws = new WebSocket(`ws://${host}`, { headers });
  const frames = inbox(ws);
  await once(ws, "open");
  ws.send(JSON.stringify({ type: "response.create", model: route.model }));
  assert.deepEqual(JSON.parse(await frames.next()), event);
  ws.close();
  await once(ws, "close");
  assert.deepEqual(sent, ["two", "two"]);
  assert.equal(checked, 4);
  const { active, settled } = await f.state();
  assert.deepEqual(active, []);
  assert.deepEqual(
    settled.map(({ bucket, amount }) => [bucket, amount]),
    [["two", 2]]
  );
});

const input = () => {
  const value = parseInference(
    "/v1/responses",
    Buffer.from(JSON.stringify({ model: route.model })),
    false
  );
  assert.ok(value);
  return value;
};

test.each([
  { room: 4, served: 4 },
  { room: 3, served: 3 },
  { room: 2, served: 2 },
])(
  "four requests on one list move together, $served find room on the other account",
  async ({ room, served }) => {
    const database = databaseInMemory();
    onTestFinished(() => {
      database.main.close();
    });
    database.main.exec("CREATE TABLE deliveries (entry TEXT)");
    const admitted = Promise.withResolvers<undefined>();
    const settled = Promise.withResolvers<undefined>();
    const sent: string[] = [];
    let checks = 0;
    let locked = false;
    // The stand-in database takes one refusal at a time. With two of them,
    // each request waits until the one before it was sent or refused.
    const turns = Array.from({ length: 4 }, () =>
      Promise.withResolvers<undefined>()
    );
    let ended = 0;
    const end = () => {
      turns[ended]?.resolve(undefined);
      ended += 1;
    };
    if (room === 2) {
      end();
    } else {
      for (const turn of turns) {
        turn.resolve(undefined);
      }
    }
    const f = fixture(
      undefined,
      { kind: "inventory", database },
      {
        fresh: () => true,
        concurrent: 4,
        inventory: () => [account("one", 4, 10), account("two", room, 5)],
        blocked: () => (locked ? [renewing] : []),
        beforeCheck: async () => {
          checks += 1;
          const place = checks;
          if (place === 4) {
            // All four hold account one before anyone sees the lock.
            const { active } = await f.state();
            assert.deepEqual(
              active.map((hold) => hold.account),
              ["one", "one", "one", "one"]
            );
            locked = true;
            admitted.resolve(undefined);
          }
          await admitted.promise;
          await turns[place - 1]?.promise;
        },
        dispatch: async (ticket) => {
          sent.push(ticket.account);
          end();
          const { active } = await f.state();
          assert.ok(active.length <= 4);
          assert.ok(active.filter((h) => h.account === "two").length <= room);
          await settled.promise;
          return Response.json({
            usage: { input_tokens: 1, output_tokens: 2 },
          });
        },
      }
    );
    let refused = 0;
    const submit = async () => {
      const signal = AbortSignal.timeout(5000);
      const session = await f.authorize(randomUUID(), signal);
      const answer = await session.dispatch(input(), {
        signal,
        write: async () => {
          await Promise.resolve();
        },
      });
      if (answer) {
        refused += 1;
        end();
        if (refused === 4 - served) {
          settled.resolve(undefined);
        }
      }
      return answer;
    };
    if (served === 4) {
      settled.resolve(undefined);
    }
    const answers = await Promise.all([submit(), submit(), submit(), submit()]);
    assert.equal(answers.filter((a) => a === undefined).length, served);
    for (const answer of answers.filter((a) => a !== undefined)) {
      assert.deepEqual(answer, {
        status: 503,
        code: "inventory_unavailable",
        retryAfterSeconds: 5,
      });
    }
    assert.deepEqual(
      sent,
      Array.from({ length: served }, () => "two")
    );
    const state = await f.state();
    assert.deepEqual(state.active, []);
    assert.deepEqual(state.cooldowns, []);
    assert.deepEqual(
      state.settled.map(({ bucket, amount }) => [bucket, amount]),
      [["two", served]]
    );
  }
);

const throttled = (headers: Record<string, string>, status: number) =>
  new Response(null, { status, headers });
const kept = {
  status: 503,
  code: "inventory_unavailable",
  retryAfterSeconds: 5,
};
const both = [account("one", 1), account("two", 1, 5)];
const spent = [account("one", 1), account("two", 1, 0)];
const unusable = [account("one", 1), account("one", 1)];
const gone = both.map((row) => ({ ...row, model: "another" }));

// The list is read for the first choice, its check, the second choice and
// that one's check.
test.each([
  {
    name: "its provider throttles",
    response: () => throttled({ "retry-after": "3600" }, 429),
    entries: ["reselecting", "retried", "throttled"],
  },
  {
    name: "the proxy refuses it on quota",
    response: () =>
      throttled({ "x-pool-refusal": "quota", "retry-after": "60" }, 503),
    entries: ["reselecting", "retried", "failed"],
  },
  {
    name: "it runs out before the second choice",
    changed: { read: 3, rows: spent },
    entries: ["reselecting", "failed"],
  },
  {
    name: "it runs out before its check",
    changed: { read: 4, rows: spent },
    entries: ["reselecting", "retried", "failed"],
  },
  {
    name: "the second choice has no usable list",
    changed: { read: 3, rows: unusable },
    entries: ["reselecting", "failed"],
  },
  {
    name: "its check has no usable list",
    changed: { read: 4, rows: unusable },
    entries: ["reselecting", "retried", "failed"],
  },
  {
    // This has nothing to do with the renewal, so the caller learns it.
    name: "nobody offers the model any more",
    changed: { read: 3, rows: gone },
    entries: ["reselecting", "failed"],
    answer: { status: 404, code: "model_unavailable" },
  },
])(
  "the caller keeps the first answer when the other account cannot serve either ($name)",
  async ({ response, changed, entries, answer = kept }) => {
    const database = databaseInMemory();
    onTestFinished(() => {
      database.main.close();
    });
    database.main.exec("CREATE TABLE deliveries (entry TEXT)");
    let reads = 0;
    let locked = false;
    const f = fixture(
      undefined,
      { kind: "inventory", database },
      {
        fresh: () => true,
        inventory: () => {
          reads += 1;
          return changed && reads >= changed.read ? changed.rows : both;
        },
        blocked: () => (locked ? [renewing] : []),
        beforeCheck: async () => {
          locked = true;
          await Promise.resolve();
        },
        ...(response && { response }),
      }
    );
    const signal = AbortSignal.timeout(5000);
    const session = await f.authorize(randomUUID(), signal);
    const refusal = await session.dispatch(input(), {
      signal,
      write: async () => {
        await Promise.resolve();
      },
    });
    assert.deepEqual(refusal, answer);
    const rows = database.main
      .prepare("SELECT entry FROM deliveries ORDER BY rowid")
      .all();
    assert.deepEqual(
      rows.map((row) => row.entry),
      entries
    );
    const { active, settled } = await f.state();
    assert.deepEqual([active, settled], [[], []]);
  }
);
