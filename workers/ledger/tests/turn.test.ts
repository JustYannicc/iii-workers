import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Effect, Schema } from "effect";
import { test } from "vitest";

import { accumulate, empty, merge, totals } from "../src/aggregate.ts";
import { bucketTime, latencyBucket, quarter, Seal } from "../src/contracts.ts";
import type { Turn } from "../src/contracts.ts";
import { validate } from "../src/ingest.ts";
import { comparePrices, estimate, snapshot } from "../src/prices.ts";

const turn: Turn = {
  bucket: quarter,
  team: "one",
  provider: "example",
  model: "small",
  input: 80,
  output: 10,
  cacheRead: 25,
  cacheWrite: 5,
  actualUsd: 0.1,
  latencyMs: 100,
  generationMs: 500,
  waitMs: 0,
  peakStreams: 2,
  status: "ok",
  final: true,
};

test("allow only the resolved shape and return a fixed failure for private material", () => {
  const delivery = { deliveryId: randomUUID(), turn };
  const canary = "private-body-canary";
  assert.deepEqual(Effect.runSync(validate(delivery)), delivery);
  for (const model of [
    "small@default",
    "~example/small",
    "@example/vendor/model",
  ]) {
    assert.equal(
      Effect.runSync(validate({ ...delivery, turn: { ...turn, model } })).turn
        .model,
      model
    );
  }
  for (const bad of [
    { ...delivery, caller: canary },
    { ...delivery, turn: { ...turn, prompt: canary } },
    { ...delivery, turn: { ...turn, team: "raw text" } },
    { ...delivery, turn: { ...turn, model: `raw?session=${canary}` } },
    { ...delivery, turn: { ...turn, bucket: quarter + 1 } },
    { ...delivery, turn: { ...turn, cacheRead: 79 } },
    { ...delivery, turn: { ...turn, actualUsd: Number.NaN } },
    { ...delivery, turn: { ...turn, output: -1 } },
    { ...delivery, deliveryId: canary },
  ]) {
    const failure = Effect.runSync(Effect.flip(validate(bad)));
    assert.equal(failure.reason, "invalid");
    assert.ok(!JSON.stringify(failure).includes(canary));
  }
  assert.equal(bucketTime(2 * quarter - 1), quarter);
  assert.equal(latencyBucket(101), 200);
  assert.equal(latencyBucket(-1), null);
  assert.equal(latencyBucket(9_000_000), null);
});

const rates = { input: 2, output: 10, cache_read: 1, cache_write: 4 };
const feed = (
  cost: typeof rates & {
    unit?: string;
    tiers?: readonly (typeof rates & {
      tier: { type: string; size: number };
    })[];
  }
) =>
  JSON.stringify({
    example: { id: "example", models: { small: { id: "small", cost } } },
  });

test("catalog units, names, prices and ordered tiers must agree before a version is usable", () => {
  const first = snapshot(feed(rates));
  assert.notEqual(first.hash, snapshot(feed({ ...rates, input: 5 })).hash);
  const tier = { ...rates, tier: { type: "context", size: 100 } };
  for (const invalid of [
    feed({ ...rates, unit: "cents" }),
    feed({ ...rates, input: -1 }),
    feed({ ...rates, tiers: [tier, tier] }),
    feed({ ...rates, tiers: [{ ...tier, tier: { type: "text", size: 100 } }] }),
    feed(rates).replace("small", "other"),
    "{}",
    "bad",
  ]) {
    assert.throws(() => snapshot(invalid));
  }
});

test("price uncached input once and apply the explicit context threshold", () => {
  const cost = {
    ...rates,
    tiers: [
      { ...rates, input: 4, tier: { type: "context" as const, size: 80 } },
    ],
  };
  assert.equal(estimate(turn, cost), 245 / 1_000_000);
  assert.equal(estimate({ ...turn, input: 81 }, cost), 349 / 1_000_000);
  assert.equal(estimate(turn, null), null);
  assert.equal(estimate(turn, { input: 1, output: 1 }), null);
  assert.equal(estimate({ ...turn, cacheRead: null }, cost), null);
  assert.equal(
    estimate({ ...turn, cacheRead: 0, cacheWrite: 0 }, { input: 0, output: 0 }),
    0
  );
});

test("merge histograms and token sums across retries, keeping billed and estimated amounts apart", () => {
  const a = empty();
  const b = empty();
  for (let i = 0; i < 20; i += 1) {
    accumulate(a, { turn, estimate: 0.25, cost: null, stale: false });
  }
  accumulate(b, {
    turn: { ...turn, latencyMs: 2000, status: "denied" },
    estimate: 0,
    cost: null,
    stale: true,
  });
  accumulate(b, {
    turn: {
      ...turn,
      final: false,
      status: "throttled",
      cacheRead: 0,
      actualUsd: null,
    },
    estimate: 0.5,
    cost: null,
    stale: false,
  });
  const result = totals(merge(a, b));
  assert.equal(result.requests, 21);
  assert.equal(result.attempts, 22);
  assert.equal(result.throttles, 1);
  assert.equal(result.blocked, 1);
  assert.equal(result.cacheShare, 525 / 1760);
  assert.equal(result.errorRate, 1 / 21);
  assert.equal(result.tokensPerSecond, 20);
  assert.equal(result.p95Ms, 100);
  assert.equal(result.actualUsd, null);
  assert.equal(result.estimatedUsd, 5.5);
  assert.equal(result.stalePrices, true);
});

test("a provider mapping is explicit and stays in the retrieved version", () => {
  const sources = JSON.stringify([{ provider: "hosted", catalog: "example" }]);
  const mapped = snapshot(feed(rates), sources);
  const key = JSON.stringify(["hosted", "small"]);
  assert.deepEqual(mapped.rates[key], { ...rates, catalog: "example" });
  assert.equal(snapshot(feed(rates)).rates[key], undefined);
  assert.equal(
    mapped.rates[JSON.stringify(["hosted", "small-latest"])],
    undefined
  );
  assert.throws(() =>
    snapshot(
      feed(rates),
      JSON.stringify([{ provider: "example", catalog: "other" }])
    )
  );
});

test("all-fresh cost uses the same context tier, including premium writes", () => {
  const cost = {
    ...rates,
    tiers: [
      {
        ...rates,
        input: 4,
        cache_write: 10,
        tier: { type: "context" as const, size: 80 },
      },
    ],
  };
  assert.deepEqual(comparePrices(turn, cost), {
    estimatedUsd: 245 / 1_000_000,
    allFreshUsd: 260 / 1_000_000,
    cacheSavingsUsd: 15 / 1_000_000,
  });
  assert.deepEqual(comparePrices({ ...turn, input: 81, cacheRead: 0 }, cost), {
    estimatedUsd: 454 / 1_000_000,
    allFreshUsd: 424 / 1_000_000,
    cacheSavingsUsd: -30 / 1_000_000,
  });
  const premium = { ...rates, input: 5, cache_read: 0, cache_write: 10 };
  assert.equal(
    comparePrices(
      { ...turn, input: 200_001 },
      { ...rates, context_over_200k: premium }
    )?.cacheSavingsUsd,
    100 / 1_000_000
  );
  assert.equal(
    comparePrices(
      { ...turn, cacheRead: 0, cacheWrite: 0 },
      { input: 0, output: 0 }
    )?.cacheSavingsUsd,
    0
  );
  assert.equal(
    comparePrices(turn, { input: 2, output: 10, cache_read: 1 }),
    null
  );
  assert.equal(comparePrices(turn, { ...rates, reasoning: 20 }), null);
  assert.equal(comparePrices({ ...turn, cacheWrite: null }, cost), null);
  assert.equal(comparePrices({ ...turn, cacheWrite: 60 }, cost), null);
});

test("the pinned comparison aggregates across retries and fails closed for a lost or mismatched rate", () => {
  const priced = {
    turn,
    estimate: estimate(turn, rates),
    cost: rates,
    stale: false,
  };
  const summary = empty();
  accumulate(summary, priced);
  accumulate(summary, {
    ...priced,
    turn: { ...turn, final: false },
    stale: true,
  });
  const result = totals(merge(empty(), summary));
  assert.equal(result.allFreshUsd, 520 / 1_000_000);
  assert.equal(result.cacheSavingsUsd, 30 / 1_000_000);
  assert.equal(result.estimatedUsd, 490 / 1_000_000);
  assert.equal(result.actualUsd, 0.2);
  assert.equal(result.stalePrices, true);
  for (const cost of [null, { ...rates, input: 9 }]) {
    const partial = empty();
    accumulate(partial, { ...priced, cost });
    const merged = totals(merge(partial, summary));
    assert.equal(merged.allFreshUsd, null);
    assert.equal(merged.cacheSavingsUsd, null);
    assert.ok(merged.estimatedUsd !== null);
  }
});

test("strict seal decoding preserves legacy evidence without upgrading it", () => {
  const read = Schema.decodeUnknownSync(Seal, { onExcessProperty: "error" });
  const legacy = { bucket: 0, poolSafe: true, poolDaySafe: true, teams: [] };
  assert.deepEqual(read(legacy), legacy);
  const current = { ...legacy, witnessVersion: 1 };
  assert.deepEqual(read(current), current);
  for (const witnessVersion of [0, 2, null, "1", true]) {
    assert.throws(() => read({ ...legacy, witnessVersion }));
  }
});
