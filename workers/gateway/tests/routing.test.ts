import { Deferred, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import type { Route } from "pool-routing";
import { expect, it } from "vitest";

import {
  authorized,
  catalog,
  resolve,
  verified,
} from "../src/routing/policy.ts";
import { fairQueue } from "../src/routing/queue.ts";
import { replay } from "../src/routing/replay.ts";
import { finish } from "../src/routing/reservations.ts";
import type { Principal } from "../src/routing/router.ts";
import type { Hold, State } from "../src/routing/store.ts";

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
      served: 0,
      denied: 0,
      throttled: 1,
      p95WaitMs: 1,
      cacheShare: null,
    },
  ]);
  expect(warm.lost.map((w) => w.unused)).toEqual([60, 90]);
  expect(cold.teams[0]?.cacheShare).toBe(0);
  expect(cold.teams[1]?.served).toBe(1);
  expect(cold.lost.map((w) => w.unused)).toEqual([60, 70]);
});

it("folds debits by bucket, retains estimates on interruption and bounds invalid cooldowns", () => {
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
  expect(interrupted.settled).toEqual([
    {
      bucket: "b",
      unit: "tokens",
      metered: false,
      provider: model.provider,
      observedAt: now - 100,
      resetAt: now + 5000,
      settledAt: now + 1,
      amount: 35,
    },
  ]);
  for (const seconds of [-1, Number.NaN, Number.MAX_SAFE_INTEGER, 0.5]) {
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
