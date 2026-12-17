import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Effect, Redacted } from "effect";
import type { Route } from "pool-routing";
import { test } from "vitest";

import {
  finish,
  recover,
  reserve,
  snapshot,
} from "../src/routing/reservations.ts";
import { prune } from "../src/routing/store.ts";
import type { State } from "../src/routing/store.ts";
import { RoutingError } from "../src/routing/types.ts";
import type { Outcome } from "../src/routing/types.ts";
import { meter } from "./routing-meter.ts";

const now = Date.parse("2026-03-08T13:30:00Z");
const route: Route = {
  provider: "lab",
  account: "one",
  model: "canonical",
  aliases: [],
  connected: true,
  healthy: true,
  restriction: null,
  observedAt: now,
  maxStreams: 3,
  billing: "quota",
  windows: [
    {
      bucket: "shared",
      shared: true,
      kind: "quota",
      unit: "requests",
      limit: 10,
      remaining: 10,
      observedAt: now,
      periodMs: 60_000,
      resetAt: now + 60_000,
    },
  ],
};
const other = { ...route, account: "two" };
const principal = {
  team: "team",
  caller: "caller",
  credential: "credential",
  admin: false,
  entitlements: [],
  expiresAt: now + 60_000,
  maxConcurrent: 3,
};
const options = {
  pool: "test",
  key: Redacted.make(randomUUID()),
  generation: 1,
  check: Effect.void,
  inventory: Effect.succeed([route, other]),
  maxAgeMs: 5000,
  maxQueue: 2,
  maxWaitMs: 500,
  pinMs: 100,
};
const empty: State = {
  generation: 1,
  keyId: "key",
  revision: 0,
  exclusions: [],
  active: [],
  pins: [],
  cooldowns: [],
  settled: [],
};
const neverSent = { kind: "never_dispatched" } as const;
const completed = { kind: "completed" } as const;

const admit = (state: State, target: Route, at = now, attempt: 1 | 2 = 1) => {
  const result = reserve(
    options,
    prune(state, at, options.maxAgeMs),
    at,
    [target],
    {
      principal,
      verify: Effect.succeed(principal),
      model: target.model,
      provider: target.provider,
      metered: target.billing === "metered",
      sessionId: "same",
      estimate: { requests: 1, tokens: 9, micros: 30 },
    },
    attempt
  );
  assert.ok(!(result instanceof RoutingError));
  const hold = result.state.active.at(-1);
  assert.ok(hold);
  return {
    state: result.state,
    close: (outcome: Outcome, time = at + 1, current: State = result.state) =>
      finish(
        prune(current, time, options.maxAgeMs),
        time,
        hold,
        outcome,
        options.pinMs
      ),
  };
};

test("a pre-dispatch refusal creates no binding and cannot refresh or replace an older pin", () => {
  assert.deepEqual(admit(empty, route).close(neverSent), empty);
  const warm = admit(empty, route).close(completed);
  for (const target of [route, other]) {
    const pending = admit(warm, target, now + 20);
    assert.deepEqual(pending.close(neverSent), warm);
    const expired = pending.close(neverSent, now + 110);
    assert.deepEqual(expired, { ...warm, pins: [] });
  }
});

test("overlapping attempts remove only their own provisional pins in either settlement order", () => {
  const warm = admit(empty, route).close(completed);
  const first = admit(warm, other, now + 2);
  const second = admit(first.state, route, now + 3);
  assert.deepEqual(second.close(neverSent), first.state);
  const earlier = first.close(neverSent, now + 4, second.state);
  assert.deepEqual(earlier.active, second.state.active.slice(1));
  assert.deepEqual(second.close(neverSent, now + 5, earlier), warm);
  const finished = first.close(completed, now + 4, second.state);
  const preserved = second.close(neverSent, now + 5, finished);
  assert.equal(preserved.pins.length, 1);
  assert.equal(preserved.pins[0]?.account, other.account);
  assert.equal(preserved.pins[0]?.until, now + 104);
  const later = second.close(completed);
  const final = first.close(neverSent, now + 5, later);
  assert.deepEqual(final.pins, later.pins);
  assert.deepEqual(final.settled, later.settled);
  assert.deepEqual(final.active, []);
});

test("denying the second selection preserves just the original rejection and cooldown", () => {
  const warm = admit(empty, route).close(completed);
  const rejected = admit(warm, route, now + 5).close({
    kind: "rejected",
    retryAfterSeconds: 30,
  });
  assert.equal(rejected.cooldowns.length, 1);
  assert.deepEqual(rejected.pins, []);
  assert.deepEqual(
    admit(rejected, other, now + 10, 2).close(neverSent),
    rejected
  );
});

test("releases all metered holds only for a definite non-send and retains earlier spend", () => {
  const paid = meter(route, "paid", now);
  const charged = admit(empty, paid).close({ kind: "interrupted" });
  assert.equal(charged.settled.length, 8);
  const next = admit(charged, paid, now + 2);
  assert.equal(snapshot(next.state).charges.length, 16);
  assert.deepEqual(next.close(neverSent), charged);
  const uncertain = next.close({ kind: "interrupted" });
  const crashed = recover(next.state, now + 3, 2);
  for (const state of [uncertain, crashed]) {
    assert.equal(state.settled.length, 8);
    for (const amount of state.settled) {
      assert.equal(
        amount.amount,
        2 *
          (charged.settled.find((c) => c.bucket === amount.bucket)?.amount ?? 0)
      );
    }
    assert.equal(state.pins.length, 1);
    assert.equal(state.pins[0]?.pending, undefined);
  }
  assert.deepEqual(recover(crashed, now + 4, 2), crashed);
});
