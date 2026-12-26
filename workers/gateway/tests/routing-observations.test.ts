import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Effect, Redacted } from "effect";
import { spendable } from "pool-routing";
import type { Route } from "pool-routing";
import { test } from "vitest";

import {
  finish,
  recover,
  reservationValid,
  reserve,
  snapshot,
} from "../src/routing/reservations.ts";
import { prune } from "../src/routing/store.ts";
import type { State } from "../src/routing/store.ts";
import { RoutingError } from "../src/routing/types.ts";

const now = 100_000;
const maxAgeMs = 5000;
const read = (
  account: string,
  observedAt: number,
  remaining = 5,
  resetAt = 150_000
): Route => ({
  account,
  provider: "lab",
  model: "v1",
  aliases: [],
  billing: "quota",
  healthy: true,
  connected: true,
  restriction: null,
  observedAt,
  maxStreams: 1,
  windows: [
    {
      bucket: "shared",
      unit: "requests",
      kind: "quota",
      shared: true,
      limit: 100,
      remaining,
      observedAt,
      resetAt,
      periodMs: 60_000,
    },
  ],
});
const empty: State = {
  generation: 1,
  keyId: "synthetic",
  revision: 0,
  active: [],
  settled: [],
  exclusions: [],
  pins: [],
  cooldowns: [],
};
const principal = {
  team: "team",
  caller: "one",
  credential: "credential",
  expiresAt: now + 5000,
  admin: false,
  entitlements: [],
  maxConcurrent: 5,
};
const options = {
  check: Effect.void,
  inventory: Effect.succeed([]),
  pool: "test",
  key: Redacted.make(randomUUID()),
  maxAgeMs,
  maxQueue: 1,
  maxWaitMs: 100,
  pinMs: 100,
  generation: 1,
};
const book = (state: State, route: Route, at = now, requests = 1) =>
  reserve(
    options,
    state,
    at,
    [route],
    {
      principal,
      verify: Effect.succeed(principal),
      model: route.model,
      estimate: { requests },
    },
    1
  );
const holdPair = () => {
  const initial = book(empty, read("a", 97_000), 97_100);
  assert.ok(!(initial instanceof RoutingError));
  const later = book(initial.state, read("b", 99_000), 99_100);
  assert.ok(!(later instanceof RoutingError));
  const [a, b] = later.state.active;
  assert.ok(a && b);
  return { a, b, state: later.state };
};

test("only a reading after recovery covers the interrupted estimate", () => {
  const lost = book(empty, read("a", now, 10), now, 7);
  assert.ok(!(lost instanceof RoutingError));
  const at = now + 2;
  const recovered = recover(lost.state, at, 2);
  const view = snapshot(recovered);
  assert.deepEqual(view.streams, []);
  assert.deepEqual(
    view.charges.map((c) => [c.amount, c.settledAt]),
    [[7, at]]
  );

  for (const observedAt of [now, at - 1, at]) {
    const route = read("b", observedAt, 10);
    const [window] = route.windows;
    assert.ok(window);
    assert.equal(spendable(route.provider, window, view), 3);
    assert.ok(book(recovered, route, at, 4) instanceof RoutingError);
  }
  // The provider reports six left. Use that balance even while the debit is stored.
  const fresh = read("b", at + 1, 6);
  assert.ok(!(book(recovered, fresh, at + 1, 6) instanceof RoutingError));
  assert.ok(book(recovered, fresh, at + 1, 7) instanceof RoutingError);
  assert.equal(prune(recovered, at + maxAgeMs, maxAgeMs).settled.length, 1);
  const pruned = prune(recovered, at + maxAgeMs + 1, maxAgeMs);
  assert.deepEqual(pruned.settled, []);
  assert.ok(
    book(pruned, read("b", at), at + maxAgeMs + 1) instanceof RoutingError
  );
  assert.ok(!(book(pruned, fresh, at + maxAgeMs + 1) instanceof RoutingError));
});

test("successive interruptions exhaust a fixed balance until a new reading covers them", () => {
  const route = read("a", now, 3);
  let state = empty;
  for (const amount of [1, 2, 3]) {
    const result = book(state, route, now + amount);
    assert.ok(!(result instanceof RoutingError));
    const [hold] = result.state.active;
    assert.ok(hold);
    state = finish(
      result.state,
      now + amount,
      hold,
      { kind: "interrupted" },
      options.pinMs
    );
    assert.deepEqual(
      snapshot(state).charges.map((c) => [c.amount, c.settledAt]),
      Array.from({ length: amount }, (_, index) => [1, now + index + 1])
    );
  }
  const refused = book(state, route, now + 4);
  assert.ok(refused instanceof RoutingError);
  assert.equal(refused.reason, "capacity");
  assert.ok(
    !(book(state, read("a", now + 4, 1), now + 4) instanceof RoutingError)
  );
});

test("a new window covers earlier settlements but carries a turn still open at reset", () => {
  const reset = now + 2;
  const previous = read("a", now, 1, reset);
  const lost = book(empty, previous);
  assert.ok(!(lost instanceof RoutingError));
  const next = read("b", reset, 1, reset + 60_000);
  const before = recover(lost.state, reset - 1, 2);
  assert.ok(book(empty, previous, reset) instanceof RoutingError);
  assert.ok(!(book(before, next, reset) instanceof RoutingError));
  assert.ok(book(lost.state, next, reset) instanceof RoutingError);
  const after = recover(lost.state, reset + 1, 2);
  assert.ok(book(after, next, reset + 1) instanceof RoutingError);
  const covered = read("b", reset + 2, 1, reset + 60_000);
  assert.ok(!(book(after, covered, reset + 2) instanceof RoutingError));
});

test("a later settled adjustment prevents an older shared reading authorizing a send", () => {
  const { a, b, state } = holdPair();
  const settled = finish(
    state,
    99_500,
    b,
    { kind: "completed" },
    options.pinMs
  );
  assert.equal(settled.settled[0]?.observedAt, 99_000);
  assert.equal(settled.settled[0]?.amount, 1);
  assert.ok(book(settled, read("c", 98_000)) instanceof RoutingError);
  assert.equal(
    reservationValid(read("a", 98_000), a, settled, now, maxAgeMs),
    false
  );
  assert.equal(
    reservationValid(read("a", 99_000, 1), a, settled, now, maxAgeMs),
    false
  );
  assert.equal(
    reservationValid(read("a", 99_000, 2), a, settled, now, maxAgeMs),
    true
  );
  // A newer balance already covers the settlement. This ticket takes the last unit.
  assert.equal(
    reservationValid(read("a", 99_900, 1), a, settled, now, maxAgeMs),
    true
  );
});

test("a fresher active sibling also fences the shared reading without counting either hold twice", () => {
  const { a, state } = holdPair();
  assert.equal(
    reservationValid(read("a", 98_000), a, state, now, maxAgeMs),
    false
  );
  assert.ok(book(state, read("c", 98_000)) instanceof RoutingError);
  assert.equal(
    reservationValid(read("a", 99_900, 1), a, state, now, maxAgeMs),
    false
  );
  assert.equal(
    reservationValid(read("a", 99_900, 2), a, state, now, maxAgeMs),
    true
  );
  const otherProvider = { ...read("c", 98_000), provider: "other" };
  assert.ok(!(book(state, otherProvider) instanceof RoutingError));
});
