import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";

import { AccessVerificationError } from "access/client";
import { test } from "vitest";
import { WebSocket } from "ws";

import { parseInference } from "../src/team/request.ts";
import { teamDoor } from "../src/team/transport.ts";
import type { Output } from "../src/team/transport.ts";
import { listen } from "./relay-fixtures.ts";
import { fixture, route } from "./team-dispatch-fixture.ts";

const body = JSON.stringify({ model: route.model });
const unexpected = (): never => {
  throw new Error("Unexpected control route");
};
test.each([
  ["authorize", undefined, []],
  ["recheck", undefined, ["authorize"]],
  ["during recheck", undefined, ["authorize", "admission"]],
  ["stopped initially", "before", []],
  ["stopped before recheck", "authorize", ["authorize", "stop"]],
] as const)(
  "owner unavailable (%s) answers 503 without another Access read",
  async (_, stop, expected) => {
    const { authorize, calls } = fixture(stop, undefined, {
      // A stopped owner can still be inside the freshness window.
      fresh: (seen) => stop !== undefined || seen.length < expected.length,
    });
    const door = teamDoor({
      authorize,
      access: unexpected,
      console: unexpected,
      health: unexpected,
      totalMs: 60_000,
    });
    try {
      const port = await listen(door.server);
      const response = await fetch(`http://127.0.0.1:${port}/v1/responses`, {
        method: "POST",
        body,
        headers: {
          authorization: `Bearer ${randomUUID()}`,
          "content-type": "application/json",
        },
      });
      assert.equal(response.status, 503);
      assert.deepEqual(await response.json(), {
        error: { code: "unavailable", message: "unavailable" },
      });
      assert.deepEqual(calls, expected);
    } finally {
      door.close();
    }
  }
);

const attempt = async (
  controls: NonNullable<Parameters<typeof fixture>[2]>,
  output: Output,
  // Once the provider may have run it, the caller must not try again.
  name: "StaleOwnerError" | "UnconfirmedTurnError" = "StaleOwnerError"
) => {
  const { authorize, calls } = fixture(undefined, undefined, controls);
  const session = await authorize(randomUUID(), output.signal);
  const input = parseInference("/v1/responses", Buffer.from(body), false);
  assert.ok(input);
  await assert.rejects(session.dispatch(input, output), { name });
  return calls;
};
const noWrite = () => ({
  signal: new AbortController().signal,
  write: unexpected,
});

test("freshness lost after the inventory check settles unsent before the provider", async () => {
  const calls = await attempt(
    { fresh: (seen) => !seen.includes("inventory") },
    noWrite()
  );
  assert.equal(calls.includes("proxy"), false);
  assert.deepEqual(calls.slice(-2), ["never_dispatched", "failed"]);
});

test("a stale throttle settles once without retry", async () => {
  const calls = await attempt(
    {
      fresh: (seen) => !seen.includes("proxy"),
      response: () =>
        new Response(null, { status: 429, headers: { "retry-after": "7" } }),
    },
    noWrite()
  );
  assert.equal(calls.includes("retry"), false);
  assert.deepEqual(calls.slice(-3), ["proxy", "rejected", "throttled"]);
});

test("a stale partial event stops the read loop before parsing or fetching more bytes", async () => {
  let reads = 0;
  const calls = await attempt(
    {
      fresh: (seen) => !seen.includes("proxy"),
      response: () =>
        new Response(
          new ReadableStream<Uint8Array>(
            {
              pull(controller) {
                reads += 1;
                if (reads === 1) {
                  controller.enqueue(Buffer.from("data: "));
                } else {
                  controller.close();
                }
              },
            },
            { highWaterMark: 0 }
          ),
          { headers: { "content-type": "text/event-stream" } }
        ),
    },
    { signal: new AbortController().signal, sendEvent: unexpected },
    "UnconfirmedTurnError"
  );
  assert.equal(reads, 1);
  assert.deepEqual(calls.slice(-2), ["interrupted", "interrupted"]);
});

test("freshness lost while parsing prevents the HTTP write", async () => {
  let parsed = false;
  let writes = 0;
  const calls = await attempt(
    {
      fresh: (seen) => {
        if (!seen.includes("proxy")) {
          return true;
        }
        const fresh = !parsed;
        parsed = true;
        return fresh;
      },
    },
    {
      signal: new AbortController().signal,
      write: async () => {
        writes += 1;
        await Promise.resolve();
      },
    },
    "UnconfirmedTurnError"
  );
  assert.equal(writes, 0);
  assert.deepEqual(calls.slice(-2), ["interrupted", "interrupted"]);
});

test("freshness lost after the last write prevents a completed settlement", async () => {
  let fresh = true;
  const calls = await attempt(
    { fresh: () => fresh },
    {
      signal: new AbortController().signal,
      write: async () => {
        fresh = false;
        await Promise.resolve();
      },
    },
    "UnconfirmedTurnError"
  );
  assert.equal(fresh, false);
  assert.deepEqual(calls.slice(-2), ["interrupted", "interrupted"]);
});

test("a stale WebSocket upgrade returns 503 before asking Access", async () => {
  const { authorize, calls } = fixture(undefined, undefined, {
    fresh: () => false,
  });
  const door = teamDoor({
    authorize,
    access: unexpected,
    console: unexpected,
    health: unexpected,
    totalMs: 60_000,
  });
  try {
    const port = await listen(door.server);
    const socket = new WebSocket(`ws://127.0.0.1:${port}/v1/responses`, {
      headers: { authorization: `Bearer ${randomUUID()}` },
    });
    const errors: unknown[] = await once(socket, "error");
    assert.match(String(errors[0]), /503/u);
    assert.deepEqual(calls, []);
  } finally {
    door.close();
  }
});

test.each(["before", "during"])(
  "the owner goes stale %s discovery",
  async (phase) => {
    const { authorize, calls } = fixture(undefined, undefined, {
      fresh: (seen) =>
        phase === "before"
          ? seen.length === 0
          : !seen.includes("initial inventory"),
    });
    const { signal } = new AbortController();
    const session = await authorize(randomUUID(), signal);
    await assert.rejects(session.discover(signal), { name: "StaleOwnerError" });
    assert.deepEqual(
      calls,
      phase === "before"
        ? ["authorize"]
        : ["authorize", "readiness", "catalog", "initial inventory"]
    );
  }
);

test("recheck itself refuses freshness lost while Access was answering", async () => {
  const { authorize, calls } = fixture(undefined, undefined, {
    fresh: (seen) => seen.length < 2,
  });
  const { signal } = new AbortController();
  const session = await authorize(randomUUID(), signal);
  await assert.rejects(session.recheck(signal), { name: "StaleOwnerError" });
  assert.deepEqual(calls, ["authorize", "admission"]);
});

test.each([1, 2, 3, 4])(
  "a pause coinciding with a denial on verification %i cannot turn it into a retry",
  async (denyAt) => {
    let checks = 0;
    const { authorize, calls } = fixture(undefined, undefined, {
      fresh: () => checks < denyAt,
      onVerify: () => {
        checks += 1;
        if (checks === denyAt) {
          throw new AccessVerificationError("denied");
        }
      },
    });
    const door = teamDoor({
      authorize,
      access: unexpected,
      console: unexpected,
      health: unexpected,
      totalMs: 60_000,
    });
    try {
      const port = await listen(door.server);
      const response = await fetch(`http://127.0.0.1:${port}/v1/responses`, {
        method: "POST",
        body,
        headers: {
          authorization: `Bearer ${randomUUID()}`,
          "content-type": "application/json",
        },
      });
      assert.equal(checks, denyAt);
      assert.equal(calls.includes("proxy"), false);
      assert.equal(response.status, 401);
      assert.equal(response.headers.has("retry-after"), false);
      assert.deepEqual(await response.json(), {
        error: { code: "unauthorized", message: "unauthorized" },
      });
    } finally {
      door.close();
    }
  }
);
