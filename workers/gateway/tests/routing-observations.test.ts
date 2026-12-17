import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Effect, Redacted } from "effect";
import type { Route } from "pool-routing";
import { test } from "vitest";

import {
  finish,
  reservationValid,
  reserve,
} from "../src/routing/reservations.ts";
import type { State } from "../src/routing/store.ts";
import { RoutingError } from "../src/routing/types.ts";

const now = 100_000;
const maxAgeMs = 5000;
const read = (account: string, observedAt: number, remaining = 5): Route => ({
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
      resetAt: 150_000,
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
const book = (state: State, route: Route, at = now) =>
  reserve(
    options,
    state,
    at,
    [route],
    {
      principal,
      verify: Effect.succeed(principal),
      model: route.model,
      estimate: { requests: 1 },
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
