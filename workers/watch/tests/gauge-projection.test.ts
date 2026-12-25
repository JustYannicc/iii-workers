import assert from "node:assert/strict";

import { Schema } from "effect";
import { GaugeView } from "health-contract/gauges";
import { test } from "vitest";

import { freshGauges, gaugeView } from "../src/gauge-projection.ts";
import type { ProjectionProvider } from "../src/projection.ts";
import type { Reading } from "../src/readings.ts";
import { makeReplay } from "../src/replay.ts";

const marker = "private-fixture";
const minute = (at: number, remaining: number, observedAt = at): Reading => ({
  regular: true,
  at,
  routes: [
    {
      provider: "provider",
      account: marker,
      billing: "quota",
      connected: true,
      healthy: true,
      observedAt: at,
      maxStreams: 3,
      streams: 0,
      model: marker,
      windows: [
        {
          bucket: marker,
          cadence: "fixed",
          kind: "quota",
          unit: "tokens",
          limit: 100,
          remaining,
          reserved: 0,
          observedAt,
          periodMs: 86_400_000,
          resetAt: 86_400_000,
          shared: false,
        },
      ],
    },
  ],
});

const snapshot = (burn: number, peak = 0, weeks = 4, spent = 0) => {
  const provider: ProjectionProvider = {
    provider: "provider",
    paid: 1,
    healthy: 1,
    monthlyUsdPerAccount: 10,
    fixedMonthlyUsd: 0,
    sharedCapacity: false,
    weeklyCapacityPerAccount: 100,
    stale: false,
    resetsAmbiguous: false,
    unknownLimit: false,
    blockedWorkUnquantified: false,
    periods: Array.from({ length: weeks }, (_, i) => ({
      complete: true,
      enrolled: 5,
      personWeeks: 5,
      burn,
      peaks: [
        {
          window: marker,
          interval: marker,
          at: 1000 + i,
          enrolled: 5,
          demand: peak,
          capacityPerAccount: 100,
        },
      ],
    })),
  };
  const history = [minute(60_000, 100), minute(120_000, 100 - spent)];
  const verify = makeReplay(provider, history, () => 5, marker);
  assert.ok(verify);
  return {
    request: {
      asOf: 180_000,
      enrolled: 5,
      reserve: 0.2,
      teamSizes: [],
      otherMonthlyUsd: 0,
      providers: [provider],
    },
    inventoryNow: minute(180_000, 100, 165_000),
    now: 180_000,
    verify,
  };
};

const estimate = (...args: Parameters<typeof snapshot>) => {
  const view = gaugeView(snapshot(...args));
  assert.ok(Schema.is(GaugeView)(view));
  assert.ok(!JSON.stringify(view).includes(marker));
  const [row] = view.providers;
  assert.ok(row && "sparePercent" in row);
  return row;
};

test("whole spare share, reserve and additions come from current inventory replay", () => {
  assert.deepEqual(estimate(65), {
    provider: "provider",
    state: "ready",
    weeks: 4,
    observedAt: 165_000,
    expiresAt: 285_000,
    subscriptions: 1,
    sparePercent: 35,
    reservePercent: 20,
    relation: "above",
    distancePoints: 15,
    additional: 0,
    additionalAtZero: 0,
    bound: "weekly",
    window: "week",
    bindingAt: null,
  });
  assert.equal(estimate(0).sparePercent, 100);
  assert.equal(estimate(80).relation, "at");
  const tight = estimate(80.01);
  assert.equal(tight.sparePercent, 19);
  assert.equal(tight.relation, "below");
  assert.equal(tight.additional, 1);
  assert.equal(tight.additionalAtZero, 0);
  const short = estimate(135);
  assert.equal(short.sparePercent, 0);
  assert.equal(short.additionalAtZero, 1);
  assert.equal(short.subscriptions, 1);
  assert.equal(estimate(65, 0, 2).subscriptions, 1);
});

test("pre-reset limits and indivisible minute loads can bind before the week", () => {
  const peak = estimate(10, 90);
  assert.equal(peak.bound, "pre_reset");
  assert.equal(peak.window, "reset");
  assert.equal(peak.bindingAt, 1000);
  assert.equal(peak.sparePercent, 10);
  const burst = estimate(10, 20, 4, 60);
  assert.equal(burst.sparePercent, 40);
  assert.equal(burst.window, "minute");
  assert.equal(burst.bindingAt, 120_000);
});

const state = (value: Parameters<typeof gaugeView>[0]) => {
  const [row] = gaugeView(value).providers;
  assert.ok(row && !("sparePercent" in row) && !("additional" in row));
  return row.state;
};

test("a missing, incomplete or old snapshot never carries an estimate", () => {
  const input = snapshot(135);
  assert.equal(state({ ...input, inventoryNow: undefined }), "waiting");
  assert.equal(state({ ...input, now: 285_000 }), "stale");
  assert.equal(
    state({
      ...input,
      inventoryNow: { at: input.now, routes: [], unavailable: true },
    }),
    "unavailable"
  );
  assert.equal(
    state({
      ...input,
      request: {
        ...input.request,
        providers: input.request.providers.map((p) => ({ ...p, paid: 2 })),
      },
    }),
    "unavailable"
  );
  assert.equal(state(snapshot(135, 0, 1)), "learning");
  for (const weeks of [2, 3]) {
    const row = estimate(10, 0, weeks);
    assert.equal(row.state, "limited");
    assert.equal(row.weeks, weeks);
  }
  const view = gaugeView(input);
  assert.deepEqual(freshGauges(view, 284_999), view);
  assert.deepEqual(freshGauges(view, 285_000).providers, [
    { provider: "provider", state: "stale", observedAt: 165_000 },
  ]);
});

test("a fractional reserve still reports a miss at the same whole point", () => {
  const input = snapshot(80);
  const [row] = gaugeView({
    ...input,
    request: { ...input.request, reserve: 0.204 },
  }).providers;
  assert.ok(row && "relation" in row);
  assert.equal(row.relation, "below");
  assert.equal(row.additional, 1);
  assert.equal(row.sparePercent, 20);
  assert.equal(row.reservePercent, 20);
  assert.equal(row.distancePoints, 0);
});

test("a reset or future observation invalidates even a newly polled window", () => {
  const input = snapshot(25);
  assert.equal(
    state({ ...input, inventoryNow: minute(input.now, 75, input.now + 1) }),
    "unavailable"
  );
  const now = 86_400_000;
  assert.equal(
    state({ ...input, now, inventoryNow: minute(now, 75) }),
    "stale"
  );
});

test("a fresh poll with an impossible current cycle or balance has no needle", () => {
  const input = snapshot(25);
  for (const invalid of [
    { resetAt: 8 * 86_400_000, periodMs: 7 * 86_400_000 },
    { resetAt: 86_400_001, cadence: "calendar_day" as const, timeZone: "UTC" },
    { remaining: 101 },
  ]) {
    const inventoryNow = {
      ...input.inventoryNow,
      routes: input.inventoryNow.routes.map((route) => ({
        ...route,
        windows: route.windows.map((w) => ({ ...w, ...invalid })),
      })),
    };
    assert.equal(state({ ...input, inventoryNow }), "unavailable");
  }
});

test("a withheld gauge counts distinct accounts without identifying a slot or team", () => {
  const input = snapshot(25);
  const [route] = input.inventoryNow.routes;
  assert.ok(route);
  const read = (prefix: string, now: number) => {
    const routes = Array.from({ length: 10 }, (_, i) => ({
      ...route,
      account: `${prefix}-account-${i}`,
      model: `${prefix}-model`,
      ...(i === 9 && { windows: [], unavailable: true, healthy: false }),
    })).flatMap((r) => [r, { ...r, model: `${prefix}-second` }]);
    return gaugeView({
      ...input,
      now,
      inventoryNow: {
        ...input.inventoryNow,
        routes,
        unmeasured: [{ provider: "meta", slots: 5 }],
      },
    });
  };
  const view = read("private-team", input.now);
  assert.deepEqual(view, read("different-team", input.now));
  assert.deepEqual(view.providers, [
    {
      provider: "provider",
      state: "unavailable",
      observedAt: input.now,
      accounts: { measured: 9, unknown: 1 },
    },
  ]);
  const decode = Schema.decodeUnknownSync(GaugeView, {
    onExcessProperty: "error",
  });
  assert.deepEqual(decode(view), view);
  const accounts = { measured: 9, unknown: 1 };
  assert.throws(() => decode({ providers: [{ ...estimate(25), accounts }] }));
  const bound = { ...estimate(25), accounts, upperBound: true };
  assert.deepEqual(decode({ providers: [bound] }).providers, [bound]);
  assert.throws(() =>
    decode({
      providers: [
        {
          ...view.providers[0],
          accounts: { ...accounts, team: marker },
        },
      ],
    })
  );
  assert.deepEqual(freshGauges(view, input.now + 120_000).providers, [
    { provider: "provider", state: "stale", observedAt: input.now },
  ]);
  assert.ok(
    !("accounts" in (read(marker, input.now + 120_000).providers[0] ?? {}))
  );
});

test("unsupported slots explain an existing withheld row only for the same capture", () => {
  const input = snapshot(30);
  const request = {
    ...input.request,
    providers: input.request.providers.map((p) => ({ ...p, provider: "meta" })),
  };
  const inventoryNow: Reading = {
    at: input.now,
    regular: true,
    routes: [],
    unmeasured: [
      { provider: "meta", slots: 2 },
      { provider: "xai", slots: 3 },
    ],
  };
  const expected = {
    provider: "meta",
    state: "unavailable",
    observedAt: input.now,
    accounts: { measured: 0, unknown: 0, unsupported: 2 },
  };
  assert.deepEqual(gaugeView({ ...input, request, inventoryNow }).providers, [
    expected,
  ]);
  // With measured routes too, dropping the unsupported slot would
  // otherwise allow a seemingly complete projection.
  const mixed = {
    ...inventoryNow,
    routes: input.inventoryNow.routes.map((route) => ({
      ...route,
      provider: "meta",
    })),
  };
  assert.deepEqual(
    gaugeView({ ...input, request, inventoryNow: mixed }).providers,
    [{ ...expected, accounts: { measured: 1, unknown: 0, unsupported: 2 } }]
  );
  assert.ok(
    !(
      "accounts" in
      (gaugeView({
        ...input,
        request,
        inventoryNow: mixed,
        now: input.now + 120_000,
      }).providers[0] ?? {})
    )
  );
  for (const capture of [
    { ...inventoryNow, unavailable: true as const },
    { ...inventoryNow, regular: false },
    { ...inventoryNow, at: input.now + 1 },
  ]) {
    assert.deepEqual(
      gaugeView({ ...input, request, inventoryNow: capture }).providers,
      [{ provider: "meta", state: "unavailable", observedAt: null }]
    );
  }
});

test("speed adds only a coarse multiple to a fresh estimate for three or more people", () => {
  const input = snapshot(40);
  const normal = gaugeView(input);
  const fast = gaugeView({ ...input, speed: () => 3 });
  assert.deepEqual(
    fast.providers,
    normal.providers.map((row) => ({ ...row, speed: 3 }))
  );
  assert.deepEqual(freshGauges(fast, 285_000), freshGauges(normal, 285_000));
  const small = { ...input, request: { ...input.request, enrolled: 2 } };
  assert.deepEqual(gaugeView({ ...small, speed: () => 3 }), gaugeView(small));
});
