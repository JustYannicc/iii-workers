import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Effect, Layer, Logger } from "effect";
import type { WideEvent } from "evlog";
import { statusHolder } from "gateway/managed";
import type { StatusHolder } from "gateway/managed";
import { call, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import manifest from "../package.json" with { type: "json" };
import { status } from "../src/contracts.ts";
import { statusLive } from "../src/status.ts";

// Serve the status read on a test worker and call it as the Gateway would.
const run = async <A, E>(
  holder: StatusHolder,
  effect: Effect.Effect<A, E, IIIWorker>
) => {
  const events: WideEvent[] = [];
  const logs: string[] = [];
  const worker = serve(statusLive({ status: holder })).pipe(
    Layer.provideMerge(
      testLayer({
        name: manifest.name,
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  const result = await Effect.runPromise(
    Effect.result(effect).pipe(
      Effect.provide(
        Layer.merge(
          worker,
          Logger.layer([
            Logger.make(({ message }) => {
              logs.push(JSON.stringify(message));
            }),
          ])
        )
      )
    )
  );
  return { events, result, logs };
};

test("before the team has recovered the worker is starting", async () => {
  const { result, events } = await run(statusHolder(), call(status, {}));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    protocol: 1,
    ready: false,
    reason: "starting",
  });
  assert.deepEqual(events[0]?.pools, { ready: false, reason: "starting" });
});

test("a ready team answers ready and nothing else", async () => {
  const holder = statusHolder();
  holder.probe = async () => {
    await Promise.resolve(undefined);
  };
  const { result, events } = await run(holder, call(status, {}));
  assert.ok(result._tag === "Success");
  assert.deepEqual(Object.keys(result.success).toSorted(), [
    "protocol",
    "ready",
  ]);
  assert.deepEqual(result.success, { protocol: 1, ready: true });
  assert.deepEqual(events[0]?.pools, { ready: true, reason: null });
});

test("a probe's failure never reaches the caller or the wide event", async () => {
  const holder = statusHolder();
  const canary = "private-canary-7f3a";
  holder.probe = async () => await Promise.reject(new Error(canary));
  const { result, events } = await run(holder, call(status, {}));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    protocol: 1,
    ready: false,
    reason: "starting",
  });
  assert.doesNotMatch(JSON.stringify(events), new RegExp(canary, "u"));
});

test("a rejected lease probe exposes no owner, generation or row in status, logs or wide events", async () => {
  const lease = {
    owner: randomUUID(),
    pool: randomUUID(),
    generation: 812_349_571,
    expires_at: randomUUID(),
  };
  const holder = statusHolder();
  holder.probe = async () =>
    await Promise.reject(new Error(JSON.stringify(lease)));
  const { result, events, logs } = await run(holder, call(status, {}));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    protocol: 1,
    ready: false,
    reason: "starting",
  });
  assert.deepEqual(events[0]?.pools, { ready: false, reason: "starting" });
  const output = JSON.stringify({ result, events, logs });
  for (const value of Object.values(lease)) {
    assert.ok(!output.includes(String(value)));
  }
});

for (const reason of [
  "starting",
  "access_unavailable",
  "ledger_unavailable",
  "draining",
  "stopped",
] as const) {
  test(`the ${reason} reply contains exactly the readiness fields`, async () => {
    const holder = statusHolder();
    holder.probe = async () => await Promise.resolve(reason);
    const { result } = await run(holder, call(status, {}));
    assert.ok(result._tag === "Success");
    assert.deepEqual(Object.keys(result.success).toSorted(), [
      "protocol",
      "ready",
      "reason",
    ]);
    assert.deepEqual(result.success, { protocol: 1, ready: false, reason });
  });
}

test("a confirmed Claude fallback stays on this writer's private status events", async () => {
  const holder = statusHolder();
  holder.restartTracking = false;
  holder.claudeFallbackObserved = true;
  holder.probe = async () => {
    await Promise.resolve(undefined);
  };
  const checkEvent = async (draining: boolean) => {
    holder.draining = draining;
    const { result, events, logs } = await run(holder, call(status, {}));
    assert.ok(result._tag === "Success");
    assert.deepEqual(
      result.success,
      draining
        ? { protocol: 1, ready: false, reason: "draining" }
        : { protocol: 1, ready: true }
    );
    assert.deepEqual(events[0]?.pools, {
      ready: !draining,
      reason: draining ? "draining" : null,
      restartTracking: false,
      claudeFallbackObserved: true,
    });
    assert.doesNotMatch(JSON.stringify(logs), /claudeFallbackObserved/u);
  };
  await checkEvent(false);
  await checkEvent(true);
  const replacement = await run(statusHolder(), call(status, {}));
  assert.deepEqual(replacement.events[0]?.pools, {
    ready: false,
    reason: "starting",
  });
});

test("only the private status event snapshots this writer's field refusals", async () => {
  const holder = statusHolder();
  const counts = holder.fieldRefusals;
  assert.ok(counts);
  counts.record("generate");
  counts.record("n");
  counts.record("n");
  const { result, events, logs } = await run(holder, call(status, {}));
  counts.record("compaction");
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    protocol: 1,
    ready: false,
    reason: "starting",
  });
  assert.deepEqual(events[0]?.pools, {
    ready: false,
    reason: "starting",
    fieldRefusals: { generate: 1, n: 2 },
  });
  assert.doesNotMatch(JSON.stringify(logs), /fieldRefusals/u);
  const later = await run(holder, call(status, {}));
  assert.deepEqual(later.events[0]?.pools, {
    ready: false,
    reason: "starting",
    fieldRefusals: { generate: 1, n: 2, compaction: 1 },
  });
  const replacement = await run(statusHolder(), call(status, {}));
  assert.deepEqual(replacement.events[0]?.pools, {
    ready: false,
    reason: "starting",
  });
});

test.each([false, true])(
  "the status event alone carries restartTracking=%s",
  async (restartTracking) => {
    const holder = statusHolder();
    holder.probe = async () => {
      await Promise.resolve(undefined);
    };
    holder.restartTracking = restartTracking;
    const { result, events } = await run(holder, call(status, {}));
    assert.ok(result._tag === "Success");
    assert.deepEqual(result.success, { protocol: 1, ready: true });
    assert.deepEqual(events[0]?.pools, {
      ready: true,
      reason: null,
      restartTracking,
    });
  }
);
