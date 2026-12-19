import assert from "node:assert/strict";

import { test } from "vitest";

import type { Reading, RouteReading, WindowReading } from "../src/readings.ts";
import { estimateBurn, forecast } from "../src/runway.ts";

const MINUTE = 60_000;
const WEEK = 7 * 24 * 60 * MINUTE;
const FAR_RESET = 1_000_000_000_000;
const provider = "sample-provider";

const window = (
  unit: string,
  remaining: number,
  observedAt: number,
  options: Partial<WindowReading> = {}
): WindowReading => ({
  bucket: `${unit}-weekly`,
  unit,
  remaining,
  limit: 10_000,
  periodMs: WEEK,
  resetAt: FAR_RESET,
  cadence: "fixed",
  observedAt,
  reserved: 0,
  shared: false,
  ...options,
});

const route = (
  account: string,
  at: number,
  windows: readonly WindowReading[],
  options: Partial<RouteReading> = {}
): RouteReading => ({
  provider,
  account,
  model: "model-a",
  connected: true,
  healthy: true,
  observedAt: at,
  maxStreams: 10,
  streams: 0,
  billing: "quota",
  windows,
  ...options,
});

const hourlyHistory = (
  now: number,
  routesAt: (index: number, at: number) => readonly RouteReading[]
): readonly Reading[] =>
  Array.from({ length: 61 }, (_, index) => {
    const at = now - (60 - index) * MINUTE;
    return { at, routes: routesAt(index, at) };
  });

test("burn uses the larger of distinct 15-minute and hourly rates", () => {
  const now = 60 * MINUTE;
  const history = hourlyHistory(now, (index, at) => {
    const amount = index <= 45 ? index : 45 + (index - 45) * 4;
    return [route("a", at, [window("tokens", 10_000 - amount, at)])];
  });

  const burn = estimateBurn(provider, history, now).byUnit.tokens;

  assert.equal(burn?.last15Minutes, 4);
  assert.equal(burn?.lastHour, 1.75);
  assert.equal(burn?.perMinute, 4);
});

test("a reset starts from the restored limit, without counting the previous balance", () => {
  const beforeAt = 4.5 * MINUTE;
  const resetAt = 5 * MINUTE;
  const now = 6 * MINUTE;
  const history: readonly Reading[] = [
    {
      at: beforeAt,
      routes: [
        route("a", beforeAt, [
          window("requests", 80, beforeAt, {
            bucket: "five-hour",
            limit: 100,
            periodMs: 5 * MINUTE,
            resetAt,
          }),
        ]),
      ],
    },
    {
      at: now,
      routes: [
        route("a", now, [
          window("requests", 90, now, {
            bucket: "five-hour",
            limit: 100,
            periodMs: 5 * MINUTE,
            resetAt: 10 * MINUTE,
          }),
        ]),
      ],
    },
  ];

  const burn = estimateBurn(provider, history, now).byUnit.requests;

  assert.equal(burn?.last15Minutes, 10);
});

test("a route and its overlapping request and token limits must serve the same work", () => {
  const now = 60 * MINUTE;
  const history = hourlyHistory(now, (index, at) => [
    route("tokens-only", at, [
      window("tokens", 60 - index, at, { bucket: "tokens-a", limit: 1000 }),
      window("requests", 1000, at, { bucket: "requests-a", limit: 1000 }),
    ]),
    route(
      "requests-only",
      at,
      [
        window("tokens", 1000, at, { bucket: "tokens-b", limit: 1000 }),
        window("requests", 60 - index, at, {
          bucket: "requests-b",
          limit: 1000,
        }),
      ],
      { model: "model-b" }
    ),
  ]);

  const result = forecast(provider, history, now);

  assert.equal(result.state, "exhausted");
  assert.equal(result.exhaustionAt, now + MINUTE);
  assert.equal(result.paid, 2);
});

test("model-specific windows stay with their model during the replay", () => {
  const now = 60 * MINUTE;
  const history = hourlyHistory(now, (index, at) => [
    route(
      "a",
      at,
      [window("tokens", 1000 - index, at, { bucket: "model-a-tokens" })],
      {
        model: "model-a",
      }
    ),
    route(
      "b",
      at,
      [window("requests", 60 - index, at, { bucket: "model-b-requests" })],
      {
        model: "model-b",
      }
    ),
  ]);

  const result = forecast(provider, history, now);

  assert.equal(result.state, "exhausted");
  assert.equal(result.exhaustionAt, now + MINUTE);
  assert.equal(result.unit, "requests");
});

test("overlapping weekly and short windows for one account are not added together", () => {
  const now = 60 * MINUTE;
  const history = hourlyHistory(now, (index, at) => [
    route("a", at, [
      window("tokens", 10_000 - index * 10, at, { bucket: "weekly" }),
      window("tokens", 5000 - index * 10, at, { bucket: "short" }),
    ]),
  ]);

  const burn = estimateBurn(provider, history, now).byModel["model-a"]?.tokens;

  assert.equal(burn?.lastHour, 10);
  assert.equal(burn?.perMinute, 10);
});

test("shared balances are counted once across account readings", () => {
  const now = 60 * MINUTE;
  const history = hourlyHistory(now, (index, at) => [
    route("a", at, [
      window("tokens", 1000 - index, at, {
        bucket: "provider-shared",
        shared: true,
        limit: 1000,
      }),
    ]),
    route("b", at, [
      window("tokens", 1000 - index, at, {
        bucket: "provider-shared",
        shared: true,
        limit: 1000,
      }),
    ]),
  ]);

  const burn = estimateBurn(provider, history, now).byUnit.tokens;

  assert.equal(burn?.perMinute, 1);
});

test("stale quota observations suppress the runway estimate", () => {
  const now = 60 * MINUTE;
  const history = hourlyHistory(now, (index, at) => [
    route("a", at, [
      window("tokens", 10_000 - index, at - (index === 60 ? 2 * MINUTE : 0)),
    ]),
  ]);

  const result = forecast(provider, history, now);

  assert.equal(result.state, "stale");
  assert.equal(result.exhaustionAt, null);
  assert.equal(result.deficit, null);
});

test("future observations suppress the runway estimate", () => {
  const now = 60 * MINUTE;
  const history = hourlyHistory(now, (index, at) => [
    route("a", index === 60 ? at + 1 : at, [window("tokens", 100 - index, at)]),
  ]);

  const result = forecast(provider, history, now);

  assert.equal(result.state, "learning");
  assert.equal(result.exhaustionAt, null);
  assert.equal(result.deficit, null);
});

test("unknown reset cadence, period, reset, or limit suppresses the runway estimate", () => {
  const now = 60 * MINUTE;
  const unknowns: readonly Partial<WindowReading>[] = [
    { cadence: undefined },
    { periodMs: null },
    { resetAt: null },
    { limit: null },
  ];

  for (const change of unknowns) {
    const history = hourlyHistory(now, (index, at) => [
      route("a", at, [window("tokens", 1000 - index, at, change)]),
    ]);
    const result = forecast(provider, history, now);
    assert.equal(result.state, "learning");
    assert.equal(result.exhaustionAt, null);
    assert.equal(result.deficit, null);
  }
});

test("all routes cooling down is an immediate exhaustion signal without burn history", () => {
  const now = MINUTE;
  const result = forecast(
    provider,
    [
      {
        at: now,
        routes: [
          route("a", now, [], { healthy: false }),
          route("b", now, [], { model: "model-b", healthy: false }),
        ],
      },
    ],
    now
  );

  assert.equal(result.state, "exhausted");
  assert.equal(result.exhaustionAt, now);
  assert.equal(result.paid, 2);
  assert.equal(result.healthy, 0);
});

test("sampling delay does not hide a shortfall, and reservations reduce the runway", () => {
  const at = hourlyHistory(60 * MINUTE, (index, time) => [
    route("a", time, [window("tokens", 100 - index, time, { reserved: 10 })]),
  ]);
  const now = 60 * MINUTE + 15_000;
  const result = forecast(provider, at, now);
  assert.equal(result.state, "low");
  assert.equal(result.exhaustionAt, now + 31 * MINUTE);
  assert.equal(result.deficit, 1);
});

test("only the bucket that has reached its reset replenishes", () => {
  const now = 60 * MINUTE;
  const history = hourlyHistory(now, (index, time) => [
    route("a", time, [
      window("tokens", 70 - index, time, {
        bucket: "short",
        resetAt: now + 5 * MINUTE,
        periodMs: 5 * 60 * MINUTE,
      }),
      window("tokens", 80 - index, time, {
        bucket: "long",
        resetAt: now + 1440 * MINUTE,
      }),
    ]),
  ]);
  assert.deepEqual(forecast(provider, history, now), {
    provider,
    paid: 1,
    healthy: 1,
    state: "low",
    exhaustionAt: now + 21 * MINUTE,
    deficit: 1,
    unit: "tokens",
    nextResetAt: now + 1440 * MINUTE,
  });
});

test("different shared buckets or limits never imply extra capacity, even on a disconnected slot", () => {
  const now = 60 * MINUTE;
  for (const change of [{ bucket: "other" }, { limit: 2000 }]) {
    const history = hourlyHistory(now, (index, at) => {
      const shared = window("tokens", 1000 - index, at, {
        limit: 1000,
        shared: true,
      });
      return [
        route("a", at, [shared]),
        route("b", at, [{ ...shared, ...change }], { connected: false }),
      ];
    });
    assert.equal(forecast(provider, history, now).state, "learning");
  }
});

test("multiple shared subscription pools with unassigned demand stay in learning", () => {
  const now = 60 * MINUTE;
  const history = hourlyHistory(now, (index, at) => [
    route("a", at, [
      window("tokens", 1000 - index, at, { bucket: "first", shared: true }),
      window("tokens", 2000 - index, at, { bucket: "second", shared: true }),
    ]),
  ]);
  const result = forecast(provider, history, now);
  assert.equal(result.state, "learning");
  assert.equal(result.exhaustionAt, null);
});

test("an empty capture ends the observation even before the old balance expires", () => {
  const now = 60 * MINUTE;
  const history = hourlyHistory(now, (_, at) => [
    route("a", at, [window("tokens", 1000, at)]),
  ]);
  assert.equal(forecast(provider, history, now).state, "healthy");
  const at = now + 1000;
  for (const row of [
    { at, routes: [] },
    { at, routes: [], unavailable: true },
  ]) {
    const interrupted = [...history, row];
    assert.equal(forecast(provider, interrupted, at).state, "stale");
    assert.deepEqual(estimateBurn(provider, interrupted, at).byUnit, {});
  }
});

test("a missing, disconnected or stale observation inside the hour is not idle time", () => {
  const now = 60 * MINUTE;
  for (const change of [
    "missing",
    "disconnected",
    "old route",
    "old balance",
    "future",
  ]) {
    const history = hourlyHistory(now, (index, at) => {
      const bad = index === 30;
      if (bad && change === "missing") {
        return [];
      }
      const observed = bad && change === "old balance" ? at - 2 * MINUTE : at;
      return [
        route("a", at, [window("tokens", 1000, observed)], {
          connected: !(bad && change === "disconnected"),
          observedAt:
            bad && change === "old route"
              ? at - 2 * MINUTE
              : at + Number(bad && change === "future"),
        }),
      ];
    });
    assert.equal(forecast(provider, history, now).state, "learning", change);
    assert.deepEqual(estimateBurn(provider, history, now).byUnit, {}, change);
  }
});

test("a shared balance does not hide the loss of a route", () => {
  const now = 60 * MINUTE;
  const history = hourlyHistory(now, (index, at) => {
    const shared = window("tokens", 1000, at, { shared: true });
    return index === 30
      ? [route("a", at, [shared])]
      : [route("a", at, [shared]), route("b", at, [shared])];
  });
  assert.equal(forecast(provider, history, now).state, "learning");
  assert.deepEqual(estimateBurn(provider, history, now).byUnit, {});
});
