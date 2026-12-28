import assert from "node:assert/strict";

import { Deferred, Effect, Fiber } from "effect";
import { GaugeFailure } from "health-contract/gauge-source";
import { forGaugeReader } from "health-contract/gauges";
import type { Gauges } from "health-contract/gauges";
import { test } from "vitest";

import { sharedGauges } from "../src/gauge-refresh.ts";
import { gaugePlan, reuseGauges } from "../src/gauge-reuse.ts";
import { readSlot } from "../src/read-slot.ts";
import { minute, route, start } from "./claude-data.ts";

const at = start + 10 * minute;
const context = {
  now: at,
  policy: {
    zone: "UTC",
    weekStartsOn: 1,
    annualLimit: null,
    failureRate: 0.05,
    otherMonthlyUsd: 0,
    reserve: 0.2,
    prices: [
      {
        provider: "claude",
        monthlyUsdPerAccount: 12,
        fixedMonthlyUsd: 0,
        priceAsOf: at,
      },
    ],
  },
  roster: {
    cutoff: null,
    since: start,
    intervals: [{ team: "a", from: start, to: at + 1, enrolled: 4 }],
  },
};
const view: Gauges = {
  providers: [
    {
      provider: "claude",
      state: "ready",
      weeks: 4,
      speed: 3,
      subscriptions: 1,
      observedAt: at,
      expiresAt: at + 2 * minute,
      sparePercent: 60,
      reservePercent: 20,
      relation: "above",
      distancePoints: 40,
      bound: "weekly",
      window: "week",
      bindingAt: null,
      additional: 0,
      additionalAtZero: 0,
    },
  ],
};
const initial = { at, regular: true, routes: [route(at, [0, 0])] };
const plan = gaugePlan(view, context, initial);
const now = at + minute;
const live = {
  ...context,
  now,
  roster: {
    ...context.roster,
    intervals: [{ team: "a", from: start, to: now + 1, enrolled: 4 }],
  },
};
const next = { at: now, regular: true, routes: [route(now, [60, 10])] };

test("fresh balances replace the old speed without extending the replay lifetime", () => {
  const fresh = reuseGauges(plan, live, [initial, next]);
  assert.ok(fresh);
  assert.equal(fresh.projectedAt, at);
  const [row] = fresh.providers;
  assert.ok(row && "sparePercent" in row);
  assert.equal(row.sparePercent, 60);
  assert.equal(row.observedAt, now);
  assert.equal(row.expiresAt, now + 2 * minute);
  assert.equal(row.speed, undefined);
  assert.equal(forGaugeReader(fresh, { speed: true }).projectedAt, undefined);
  assert.equal(plan.stamp?.until, at + 15 * minute);
  assert.equal(reuseGauges(plan, live, [next]), undefined);
  assert.equal(
    reuseGauges(plan, { ...live, now: at + 15 * minute }, [initial, next]),
    undefined
  );
});

test("changed evidence and a changed-then-restored inventory invalidate the replay", () => {
  const { policy } = live;
  const { roster } = live;
  for (const changed of [
    { ...live, policy: { ...policy, reserve: 0.4 } },
    { ...live, policy: { ...policy, prices: [] } },
    { ...live, roster: { ...roster, cutoff: now } },
    {
      ...live,
      roster: {
        ...roster,
        intervals: roster.intervals.map((r) => ({ ...r, enrolled: 3 })),
      },
    },
  ]) {
    assert.equal(reuseGauges(plan, changed, [initial, next]), undefined);
  }
  const base = route(now, [60, 10]);
  for (const changed of [
    { ...base, connected: false, healthy: false, windows: [] },
    { ...base, account: "other" },
    { ...base, model: "sonnet" },
    { ...base, maxStreams: 9 },
  ]) {
    const replacement = { ...next, at: at + minute / 2, routes: [changed] };
    assert.equal(
      reuseGauges(plan, live, [initial, replacement, next]),
      undefined
    );
  }
});

test("an account that waits after a refusal keeps the replay", () => {
  const waiting = [{ ...route(now, [60, 10]), healthy: false }];
  const fresh = reuseGauges(plan, live, [
    initial,
    { ...next, routes: waiting },
  ]);
  assert.equal(fresh?.projectedAt, at);
});

// The provider refuses the second model for good.
const both = (time: number, healthy: boolean) => ({
  at: time,
  regular: true,
  routes: [
    { ...route(time, [0, 0], "a", "opus"), healthy },
    { ...route(time, [0, 0], "a", "sonnet"), healthy: false },
  ],
});

test("a short wait beside a refused model keeps the replay", () => {
  const own = gaugePlan(view, context, both(at, true));
  const fresh = reuseGauges(own, live, [both(at, true), both(now, false)]);
  assert.equal(fresh?.projectedAt, at);
});

test("a Claude session that starts or ends keeps the replay, another provider's reset ends it", () => {
  const base = route(now, [60, 10]);
  const reset = (provider: string, resetAt: number) => ({
    ...base,
    provider,
    windows: base.windows.map((w) => ({ ...w, resetAt })),
  });
  const until = (provider: string) =>
    gaugePlan(
      { ...view, providers: view.providers.map((r) => ({ ...r, provider })) },
      context,
      { ...initial, routes: [reset(provider, now)] }
    ).stamp?.until;
  assert.ok((until("claude") ?? 0) > now);
  assert.equal(until("codex"), now);
  const moved = {
    ...next,
    at: at + minute / 2,
    routes: [reset("claude", now + minute)],
  };
  assert.ok(reuseGauges(plan, live, [initial, moved, next]));
});

test("ten tabs share a replay and can refresh while a forecast holds the planner", async () => {
  const slot = readSlot();
  let replays = 0;
  assert.ok(plan.stamp);
  const livePlan = {
    ...plan,
    stamp: { ...plan.stamp, until: Number.MAX_SAFE_INTEGER },
  };
  const replay = Effect.sync(() => {
    replays += 1;
    return livePlan;
  });
  await Effect.runPromise(
    Effect.gen(function* concurrent() {
      const read = yield* sharedGauges(
        replay,
        slot,
        (previous) => Effect.succeed(previous.view),
        Effect.void
      );
      const tabs = Effect.all(
        Array.from({ length: 10 }, () => read),
        { concurrency: "unbounded" }
      );
      const results = yield* tabs;
      assert.equal(results.length, 10);
      assert.equal(replays, 1);
      const forecast = yield* slot.page(tabs, "busy");
      assert.deepEqual(forecast, results);
      assert.equal(replays, 1);
    })
  );
});

test("an invalidation during a forecast gets busy and never displaces it", async () => {
  const slot = readSlot();
  let replays = 0;
  assert.ok(plan.stamp);
  const livePlan = {
    ...plan,
    stamp: { ...plan.stamp, until: Number.MAX_SAFE_INTEGER },
  };
  const replay = Effect.sync(() => {
    replays += 1;
    return livePlan;
  });
  await Effect.runPromise(
    Effect.gen(function* competing() {
      const read = yield* sharedGauges(
        replay,
        slot,
        () => Effect.succeed(undefined),
        Effect.void
      );
      yield* read;
      const started = yield* Deferred.make<undefined>();
      const done = yield* Deferred.make<undefined>();
      const forecast = yield* slot
        .page(
          Deferred.succeed(started, undefined).pipe(
            Effect.andThen(Deferred.await(done))
          ),
          "busy"
        )
        .pipe(Effect.forkChild);
      yield* Deferred.await(started);
      const rejected = yield* Effect.flip(read);
      assert.equal(rejected.reason, "busy");
      yield* Deferred.succeed(done, undefined);
      yield* Fiber.join(forecast);
      assert.equal(replays, 1);
      yield* read;
      assert.equal(replays, 2);
    })
  );
});

test("loss of generation prevents publication even after replay", async () => {
  let checked = 0;
  const fail = new GaugeFailure({ reason: "unavailable" });
  const generation = Effect.suspend(() => {
    checked += 1;
    return checked === 1 ? Effect.void : Effect.fail(fail);
  });
  const read = await Effect.runPromise(
    sharedGauges(
      Effect.succeed(plan),
      readSlot(),
      () => Effect.succeed(view),
      generation
    )
  );
  assert.equal(await Effect.runPromise(Effect.flip(read)), fail);
});

test("a speed refresh cannot turn a bound into an exact projection", () => {
  const [row] = view.providers;
  assert.ok(row && "sparePercent" in row);
  const bounded = gaugePlan(
    { providers: [{ ...row, upperBound: true }] },
    context,
    initial
  );
  const fresh = reuseGauges(bounded, live, [initial, next]);
  assert.ok(fresh);
  const [current] = forGaugeReader(fresh, {
    bounds: true,
    live: true,
  }).providers;
  assert.ok(current && "sparePercent" in current && current.upperBound);
  assert.equal(current.sparePercent, 60);
  assert.equal(
    forGaugeReader(fresh, { live: true }).providers[0]?.state,
    "unavailable"
  );
});
