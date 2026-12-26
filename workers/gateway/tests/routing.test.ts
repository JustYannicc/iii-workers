import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Deferred, Effect, Fiber, Layer, Redacted } from "effect";
import { TestClock } from "effect/testing";
import { testLayer } from "iii-effect";
import { layer as sqlLayer } from "iii-effect-adapters/sql-client";
import type { Route } from "pool-routing";
import { expect, it } from "vitest";

import {
  binding,
  compatibleBudget,
  expires,
  completeMeter,
} from "../src/routing/budgets.ts";
import {
  authorized,
  catalog,
  matchesInactive,
  resolve,
  verified,
} from "../src/routing/policy.ts";
import { fairQueue } from "../src/routing/queue.ts";
import { replay } from "../src/routing/replay.ts";
import { finish, reserve, recover } from "../src/routing/reservations.ts";
import { RoutingError, makeRouter } from "../src/routing/router.ts";
import type { Principal } from "../src/routing/router.ts";
import type { Hold, State } from "../src/routing/store.ts";
import { meter as meteredSlot } from "./routing-meter.ts";

const now = 100_000;
const principal: Principal = {
  admin: false,
  team: "a",
  caller: "one",
  credential: "k",
  expiresAt: now + 10,
  maxConcurrent: 2,
  entitlements: [],
};
const model = { provider: "p", model: "v1" };
const route: Route = {
  ...model,
  account: "first",
  billing: "quota",
  aliases: ["latest"],
  connected: true,
  healthy: true,
  maxStreams: 2,
  observedAt: now,
  restriction: null,
  windows: [],
};
const scope = {
  organization: "o",
  workspace: "w",
  project: "p",
  product: "service",
  group: "access",
  expiresAt: now + 1,
};
const restricted = { ...route, restriction: scope };
const grant = { ...scope, provider: "p" };

it("keeps only explicit provider exclusions across refresh and rejects ambiguous aliases before filtering", () => {
  const other = { ...route, provider: "different" };
  const refresh = [route, other, { ...route, model: "v2", aliases: [] }];
  expect(catalog(refresh, principal, now, [model])).toEqual([
    { ...model, enabled: false },
    { provider: "different", model: "v1", enabled: true },
    { provider: "p", model: "v2", enabled: true },
  ]);
  expect(resolve(refresh, "latest")).toBeUndefined();
  expect(resolve(refresh, "v1")).toBeUndefined();
  expect(resolve(refresh, "latest", "p")).toEqual(model);
  expect(
    resolve([route, { ...route, model: "latest", aliases: [] }], "latest", "p")
  ).toBeUndefined();
  expect(authorized(refresh, principal, now, [model], model)).toEqual([]);
  expect(authorized(refresh, principal, now, [model], other)).toEqual([other]);
});

it("keeps an entitled model visible while quarantine blocks a warm account and retries", () => {
  const first: Route = {
    ...route,
    windows: [
      {
        bucket: "shared",
        kind: "quota",
        unit: "requests",
        shared: true,
        limit: 10,
        remaining: 10,
        observedAt: now,
        periodMs: 1000,
        resetAt: now + 1000,
      },
    ],
  };
  const neighbor = { ...first, account: "second" };
  const options = {
    pool: "pool",
    generation: 1,
    check: Effect.void,
    inventory: Effect.succeed([first, neighbor]),
    key: Redacted.make(randomUUID()),
    maxQueue: 1,
    maxWaitMs: 10,
    pinMs: 200,
    maxAgeMs: 5000,
  };
  const empty: State = {
    generation: 1,
    keyId: "key",
    revision: 0,
    exclusions: [],
    active: [],
    settled: [],
    pins: [],
    cooldowns: [],
  };
  const request = {
    principal,
    verify: Effect.succeed(principal),
    sessionId: "session",
    model: "latest",
    estimate: { requests: 1 },
  };
  const initial = reserve(options, empty, now, [first], request, 1);
  assert.ok(!(initial instanceof RoutingError));
  const [hold] = initial.state.active;
  assert.ok(hold && hold.pin !== null);
  const warm = finish(
    initial.state,
    now,
    hold,
    { kind: "completed" },
    options.pinMs
  );
  for (const blocked of [
    { ...first, healthy: false },
    { ...first, connected: false },
  ]) {
    const routes = [blocked];
    assert.deepEqual(catalog(routes, principal, now, []), [
      { ...model, enabled: true },
    ]);
    for (const name of [model.model, "latest"]) {
      const target = resolve(routes, name);
      assert.deepEqual(target, model);
      const eligible = authorized(routes, principal, now, [], target, name);
      assert.deepEqual(eligible, [blocked]);
      const denied = reserve(
        options,
        warm,
        now,
        eligible,
        { ...request, model: name },
        1
      );
      assert.ok(denied instanceof RoutingError);
      assert.equal(denied.reason, "capacity");
      assert.equal(denied.inventory, "unreadable");
      assert.equal(denied.retryAfterSeconds, 5);
    }
    const choices = authorized(
      [blocked, neighbor],
      principal,
      now,
      [],
      model,
      request.model
    );
    const next = reserve(options, warm, now, choices, request, 1);
    assert.ok(!(next instanceof RoutingError));
    assert.equal(next.ticket.account, neighbor.account);
    assert.equal(next.ticket.model, model.model);
    const [attempt] = next.state.active;
    assert.ok(attempt);
    const rejected = finish(
      next.state,
      now,
      attempt,
      { kind: "rejected", retryAfterSeconds: 1 },
      options.pinMs
    );
    const retry = reserve(options, rejected, now, [blocked], request, 2);
    assert.ok(retry instanceof RoutingError);
    assert.equal(retry.reason, "capacity");
    assert.equal(retry.inventory, undefined);
    assert.equal(retry.retryAfterSeconds, 1);
    assert.deepEqual(rejected.active, []);
    assert.deepEqual(rejected.settled, warm.settled);
  }
});

it("requires the entire unexpired restricted scope on both discovery and dispatch", () => {
  const entitled = { ...principal, entitlements: [grant] };
  expect(authorized([restricted], entitled, now, [], model)).toEqual([
    restricted,
  ]);
  expect(catalog([restricted], entitled, now, [])).toEqual([
    { ...model, enabled: true },
  ]);
  expect(authorized([restricted], principal, now, [], model)).toEqual([]);
  expect(
    authorized(
      [{ ...restricted, restriction: { ...scope, expiresAt: now } }],
      entitled,
      now,
      [],
      model
    )
  ).toEqual([]);
  for (const mismatch of [
    { provider: "another" },
    { group: "" },
    { workspace: "x" },
    { organization: "x" },
    { project: "x" },
    { product: "x" },
    { expiresAt: now },
  ]) {
    const user = { ...principal, entitlements: [{ ...grant, ...mismatch }] };
    expect(catalog([restricted], user, now, [])).toEqual([]);
    expect(authorized([restricted], user, now, [], model)).toEqual([]);
  }
  expect(verified({ ...principal, expiresAt: now }, now)).toBe(false);
  expect(verified({ ...principal, maxConcurrent: 0 }, now)).toBe(false);
});

it("rotates teams and callers, preserves FIFO and frees cancelled places", async () => {
  await Effect.runPromise(
    Effect.gen(function* rotate() {
      const queue = fairQueue(5, 1000);
      const start = yield* Deferred.make<undefined>();
      const hold = yield* Effect.forkChild(
        queue(principal, Deferred.await(start)),
        { startImmediately: true }
      );
      const order: string[] = [];
      const join = (team: string, caller: string, id: string) =>
        Effect.forkChild(
          queue(
            { ...principal, team, caller },
            Effect.sync(() => order.push(id))
          ),
          { startImmediately: true }
        );
      const a = yield* join("a", "one", "a1");
      const b = yield* join("a", "one", "a2");
      const c = yield* join("a", "two", "a3");
      const d = yield* join("b", "other", "b1");
      const cancelled = yield* join("c", "other", "cancelled");
      expect((yield* Effect.flip(queue(principal, Effect.void))).reason).toBe(
        "queue_full"
      );
      yield* Fiber.interrupt(cancelled);
      const e = yield* join("b", "other", "b2");
      yield* Deferred.succeed(start, undefined);
      yield* Fiber.join(hold);
      for (const fiber of [a, b, c, d, e]) {
        yield* Fiber.join(fiber);
      }
      expect(order).toEqual(["a1", "b1", "a3", "b2", "a2"]);
    })
  );
});

it("expires waits and releases the next decision on interruption", async () => {
  await Effect.runPromise(
    Effect.gen(function* expire() {
      const queue = fairQueue(1, 500);
      const hold = yield* Effect.forkChild(queue(principal, Effect.never), {
        startImmediately: true,
      });
      const waiting = yield* Effect.forkChild(
        Effect.flip(queue(principal, Effect.void)),
        { startImmediately: true }
      );
      yield* TestClock.adjust(501);
      expect((yield* Fiber.join(waiting)).reason).toBe("queue_full");
      yield* Fiber.interrupt(hold);
      expect(yield* queue(principal, Effect.succeed("open"))).toBe("open");
    }).pipe(Effect.provide(TestClock.layer()))
  );
});

it("compares warm and cold synthetic turns, charging quota independently from cache hits", () => {
  const quota = {
    bucket: "a",
    limit: 100,
    remaining: 100,
    unit: "tokens",
    kind: "quota",
    shared: false,
    observedAt: now,
    resetAt: now + 60_000,
    periodMs: 60_000,
  } as const;
  const routes = [
    { ...route, windows: [quota] },
    {
      ...route,
      account: "second",
      windows: [{ ...quota, bucket: "b", remaining: 90 }],
    },
  ];
  const one = {
    team: "a",
    at: now,
    session: "one",
    waitMs: 1,
    durationMs: 10,
    estimate: { tokens: 30 },
    actual: { tokens: 20 },
    routes,
    input: 100,
    reusable: 80,
  };
  const trace = [
    one,
    { ...one, at: now + 50, waitMs: 5 },
    {
      ...one,
      at: now + 100,
      team: "b",
      throttle: { account: "second", until: now + 10_000 },
    },
  ];
  const warm = replay(trace, now + 60_000, 120_000, 300_000);
  const cold = replay(trace, now + 60_000, 120_000, 300_000, false);
  expect(warm.teams).toEqual([
    {
      team: "a",
      served: 2,
      denied: 0,
      throttled: 0,
      p95WaitMs: 5,
      cacheShare: 0.4,
    },
    {
      team: "b",
      served: 1,
      denied: 0,
      throttled: 1,
      p95WaitMs: 1,
      cacheShare: 0,
    },
  ]);
  expect(warm.lost.map((w) => w.unused)).toEqual([40, 90]);
  expect(cold.teams[0]?.cacheShare).toBe(0);
  expect(cold.teams[1]?.served).toBe(1);
  expect(cold.lost.map((w) => w.unused)).toEqual([60, 70]);
});

it("totals debits by bucket, retains estimates on interruption and bounds invalid cooldowns", () => {
  const hold: Hold = {
    ...model,
    id: "turn",
    attempt: 1,
    caller: "c",
    credential: "k",
    team: "t",
    pin: null,
    account: "first",
    estimates: [
      {
        bucket: "b",
        metered: false,
        meter: null,
        amount: 20,
        resetAt: now + 5000,
        unit: "tokens",
        observedAt: now - 100,
      },
    ],
  };
  const other = { ...hold, id: "other" };
  const state: State = {
    generation: 1,
    keyId: "key",
    revision: 0,
    exclusions: [],
    active: [hold, other],
    pins: [],
    settled: [],
    cooldowns: [],
  };
  const settled = finish(
    state,
    now,
    hold,
    { kind: "completed", actual: { tokens: 15 } },
    1000
  );
  const interrupted = finish(
    settled,
    now + 1,
    other,
    { kind: "interrupted" },
    1000
  );
  expect(interrupted.active).toEqual([]);
  const entry = {
    bucket: "b",
    unit: "tokens",
    metered: false,
    meter: null,
    provider: model.provider,
    observedAt: now - 100,
    resetAt: now + 5000,
  };
  expect(interrupted.settled).toEqual([
    { ...entry, settledAt: now, amount: 15 },
    // The running total, which an earlier release takes for the whole.
    { ...entry, settledAt: now + 1, amount: 35 },
  ]);
  const long = finish(
    state,
    now,
    hold,
    { kind: "rejected", retryAfterSeconds: 3_000_000 },
    1000
  );
  expect(long.cooldowns[0]?.retryAt).toBe(now + 3_000_000_000);
  for (const seconds of [-1, Number.NaN, 0.5]) {
    const rejected = finish(
      state,
      now,
      hold,
      { kind: "rejected", retryAfterSeconds: seconds },
      1000
    );
    expect(rejected.cooldowns[0]?.retryAt).toBe(now + 60_000);
    expect(rejected.settled).toEqual([]);
  }
});

it("refuses an alias advertised only by an unauthorized route", () => {
  const open = { ...route, aliases: [], account: "open" };
  const routes = [restricted, open];
  expect(authorized(routes, principal, now, [], model, "latest")).toEqual([]);
  expect(authorized(routes, principal, now, [], model)).toEqual([open]);
  expect(
    authorized(
      routes,
      { ...principal, entitlements: [grant] },
      now,
      [],
      model,
      "latest"
    )
  ).toEqual(routes);
});

it("requires explicit metered dispatch and carries an interrupted charge into the next window", () => {
  const limit = {
    limit: 10,
    remaining: 10,
    periodMs: 1000,
    observedAt: now,
    resetAt: now + 100,
    cadence: "fixed",
    timeZone: "UTC",
    shared: true,
  } as const;
  const paid: Route = {
    ...route,
    account: "a",
    billing: "metered",
    quotaScope: "pool",
    windows: [
      { ...limit, bucket: "requests", unit: "requests", kind: "rate" },
      { ...limit, bucket: "budget", unit: "micros", kind: "spend" },
    ],
  };
  const empty: State = {
    generation: 1,
    keyId: "key",
    revision: 0,
    exclusions: [],
    active: [],
    settled: [],
    pins: [],
    cooldowns: [],
  };
  const options = {
    pool: "pool",
    generation: 1,
    check: Effect.void,
    inventory: Effect.succeed([paid]),
    key: Redacted.make(randomUUID()),
    maxQueue: 1,
    maxWaitMs: 10,
    pinMs: 200,
    maxAgeMs: 5000,
  };
  const request = {
    ...model,
    principal,
    verify: Effect.succeed(principal),
    estimate: { micros: 9, requests: 1 },
  };
  const optIn = { ...request, metered: true };
  for (const denied of [
    request,
    { ...optIn, model: "latest" },
    { ...optIn, provider: undefined },
  ]) {
    expect(reserve(options, empty, now, [paid], denied, 1)).toMatchObject({
      reason: "model_unavailable",
    });
  }
  expect(reserve(options, empty, now, [paid], optIn, 2)).toMatchObject({
    reason: "model_unavailable",
  });
  const slot: Route = {
    ...paid,
    windows: [
      ...paid.windows,
      {
        ...limit,
        bucket: "slot:budget",
        unit: "micros",
        kind: "spend",
        shared: false,
      },
    ],
  };
  const decision = reserve(options, empty, now, [slot], optIn, 1);
  if (decision instanceof RoutingError) {
    throw decision;
  }
  const retained = {
    ...slot,
    inactive: true,
    healthy: false,
    connected: false,
    model: "hidden",
    restriction: scope,
  };
  const smaller = { ...optIn, estimate: { micros: 1, requests: 1 } };
  const renamed = { ...paid, quotaScope: "renamed", account: "replacement" };
  expect(
    compatibleBudget(decision.state, [retained, paid], model.provider, now)
  ).toBe(true);
  expect(
    compatibleBudget(
      decision.state,
      [{ ...slot, account: "changed" }],
      model.provider,
      now
    )
  ).toBe(false);
  expect(compatibleBudget(decision.state, [renamed], model.provider, now)).toBe(
    false
  );
  expect(compatibleBudget(decision.state, [renamed], "unrelated", now)).toBe(
    true
  );
  expect(
    compatibleBudget(decision.state, [retained, renamed], model.provider, now)
  ).toBe(true);
  for (const windows of [
    paid.windows.map((w) => ({ ...w, bucket: `new-${w.bucket}` })),
    paid.windows.map((w) => ({ ...w, limit: 20, remaining: 20 })),
  ]) {
    expect(
      compatibleBudget(
        decision.state,
        [{ ...renamed, windows }],
        model.provider,
        now
      )
    ).toBe(false);
  }
  expect(
    reserve(options, decision.state, now, [renamed], smaller, 1)
  ).toMatchObject({ ticket: { account: "replacement" } });
  expect(
    reserve(options, decision.state, now, [renamed], optIn, 1)
  ).toMatchObject({ reason: "capacity" });
  const restarted = recover(decision.state, now + 101, 2);
  const after = (time: number) => ({
    ...paid,
    account: "b",
    windows: paid.windows.map((w) => ({
      ...w,
      resetAt: time,
      observedAt: time - 995,
    })),
  });
  const rolled = {
    ...retained,
    windows: retained.windows.map((w) => ({ ...w, resetAt: now + 1100 })),
  };
  expect(
    compatibleBudget(restarted, [after(now + 1100)], model.provider, now + 106)
  ).toBe(false);
  expect(
    compatibleBudget(
      restarted,
      [rolled, after(now + 1100)],
      model.provider,
      now + 106
    )
  ).toBe(true);
  expect(
    compatibleBudget(restarted, [after(now + 2100)], model.provider, now + 1100)
  ).toBe(true);
  expect(
    reserve(options, restarted, now + 106, [after(now + 1100)], optIn, 1)
  ).toMatchObject({ reason: "capacity" });
  expect(
    reserve(options, restarted, now + 1106, [after(now + 2100)], optIn, 1)
  ).toMatchObject({ ticket: { account: "b" } });
});

it("expires uncertain spend at the next calendar boundary even across shorter days and months", () => {
  for (const [cadence, timeZone, start, end] of [
    [
      "calendar_day",
      "America/Los_Angeles",
      "2026-03-08T08:00:00Z",
      "2026-03-09T07:00:00Z",
    ],
    [
      "calendar_day",
      "America/Los_Angeles",
      "2026-11-01T07:00:00Z",
      "2026-11-02T08:00:00Z",
    ],
    ["calendar_month", "UTC", "2026-02-01T00:00:00Z", "2026-03-01T00:00:00Z"],
  ] as const) {
    const resetAt = Date.parse(start);
    const meter = binding("a", {
      bucket: "b",
      kind: "spend",
      unit: "micros",
      shared: true,
      limit: 10,
      remaining: 10,
      observedAt: resetAt - 1,
      resetAt,
      periodMs: 86_400_000,
      timeZone,
      cadence,
    });
    expect(
      expires(
        {
          resetAt,
          meter,
          metered: true,
          bucket: "b",
          unit: "micros",
          observedAt: resetAt - 1,
          amount: 10,
        },
        resetAt + 1
      )
    ).toBe(Date.parse(end));
  }
});

it("retains only accounting metadata of inactive slots", () => {
  const inactive = {
    ...route,
    inactive: true,
    healthy: false,
    connected: false,
    aliases: ["private-alias"],
  };
  expect(catalog([inactive], principal, now, [])).toEqual([]);
  expect(resolve([route, inactive], "private-alias")).toBeUndefined();
  expect(authorized([route, inactive], principal, now, [], model)).toEqual([
    route,
  ]);
});

it("refuses any missing or misclassified metered ceiling including on inactive keys", () => {
  const paid = meteredSlot(route, "slot", Date.parse("2026-03-08T13:30:00Z"));
  expect(completeMeter(paid)).toBe(true);
  for (const window of paid.windows) {
    expect(
      completeMeter({
        ...paid,
        windows: paid.windows.filter((w) => w !== window),
      })
    ).toBe(false);
    assert.ok(window.resetAt !== null);
    for (const change of [
      { resetAt: null },
      { resetAt: window.resetAt + 1 },
      { unit: "basis_points" as const },
      { shared: !window.shared },
    ]) {
      expect(
        completeMeter({
          ...paid,
          inactive: true,
          windows: paid.windows.map((w) =>
            w === window ? { ...w, ...change } : w
          ),
        })
      ).toBe(false);
    }
  }
});

it("distinguishes confirmed denial from verifier outages on admission and policy writes", async () => {
  let inventoryCalls = 0;
  const router = makeRouter({
    pool: "pool",
    generation: 1,
    check: Effect.void,
    inventory: Effect.sync(() => {
      inventoryCalls += 1;
      return [route];
    }),
    key: Redacted.make(randomUUID()),
    maxQueue: 1,
    maxWaitMs: 5000,
    pinMs: 200,
    maxAgeMs: 5000,
  });
  const layer = sqlLayer({ dialect: "postgres" }).pipe(
    Layer.provide(testLayer())
  );
  const denied = new RoutingError({ reason: "denied", retryAfterSeconds: 1 });
  const limited = new RoutingError({
    reason: "rate_limited",
    retryAfterSeconds: 29,
  });
  const forbidden = new RoutingError({
    reason: "forbidden",
    retryAfterSeconds: 1,
  });
  const unavailable = new RoutingError({
    reason: "unavailable",
    retryAfterSeconds: 17,
  });

  const unknown = new RoutingError({
    reason: "unavailable",
    retryAfterSeconds: 1,
  });
  await Effect.runPromise(
    Effect.gen(function* checkVerification() {
      for (const [failure, expected] of [
        [denied, denied],
        [forbidden, forbidden],
        [limited, limited],
        [unavailable, unavailable],
        ["private diagnostic", unknown],
      ] as const) {
        const gate = yield* Deferred.make<undefined>();
        const first = yield* Effect.forkChild(
          Effect.flip(
            router.admit(
              {
                ...model,
                principal,
                estimate: { requests: 1 },
                verify: Deferred.await(gate).pipe(
                  Effect.andThen(Effect.fail(denied))
                ),
              },
              () => Effect.void
            )
          ),
          { startImmediately: true }
        );
        let dispatched = 0;
        let verifiedAtExit = false;
        const verify = Effect.suspend(() => {
          verifiedAtExit = true;
          return Effect.fail(failure);
        });
        const admit = router.admit(
          { ...model, principal, estimate: { requests: 1 }, verify },
          () => Effect.void
        );
        const queued = yield* Effect.forkChild(
          Effect.flip(
            admit.pipe(
              Effect.tap(() =>
                Effect.sync(() => {
                  dispatched += 1;
                })
              )
            )
          ),
          { startImmediately: true }
        );
        expect(verifiedAtExit).toBe(false);
        yield* Deferred.succeed(gate, undefined);
        yield* Fiber.join(first);
        expect(yield* Fiber.join(queued)).toEqual(expected);
        expect(verifiedAtExit).toBe(true);
        expect(dispatched).toBe(0);
        const change = router.setEnabled(verify, {
          ...model,
          enabled: false,
          revision: 0,
        });
        expect(yield* Effect.flip(change)).toEqual(expected);
        expect(inventoryCalls).toBe(0);
      }
    }).pipe(Effect.provide(layer))
  );
});

it("requires explicit operator retirement of an offline Gemini service slot", () => {
  const accounts = new Set(["retired"]);
  const retired: Route = {
    ...route,
    provider: "gemini-api",
    account: "retired",
    billing: "metered",
    inactive: true,
    connected: false,
    healthy: false,
  };
  expect(matchesInactive([retired], accounts)).toBe(true);
  expect(matchesInactive([retired], new Set())).toBe(false);
  expect(matchesInactive([], accounts)).toBe(false);
  expect(matchesInactive([retired, retired], accounts)).toBe(false);
  expect(matchesInactive([route], accounts, route.provider)).toBe(true);
  for (const change of [
    { provider: "another" },
    { billing: "quota" as const },
    { inactive: false },
    { connected: true },
    { healthy: true },
    { account: "different" },
  ]) {
    expect(matchesInactive([{ ...retired, ...change }], accounts)).toBe(false);
  }
});
