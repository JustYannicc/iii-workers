import assert from "node:assert/strict";

import type { Route, Window } from "pool-routing";
import { test } from "vitest";

import { finish, reserve } from "../src/routing/reservations.ts";
import type { State } from "../src/routing/store.ts";
import { RoutingError } from "../src/routing/types.ts";
import { now, options, opus, request, route, sonnet } from "./claude-routes.ts";
import { meter } from "./routing-meter.ts";

const second = 1000;
const hour = 3_600_000;
const week = 6 * 24 * hour;
const empty: State = {
  generation: 1,
  keyId: "synthetic",
  revision: 0,
  exclusions: [],
  active: [],
  settled: [],
  cooldowns: [],
  pins: [],
};

/** An account read at `now`. Percents left on the five hours, the week, then
 * Opus's, Sonnet's, the OAuth apps' and Cowork's week. */
const account = (
  left: readonly number[],
  {
    name = "a",
    model = sonnet,
    ...fields
  }: Partial<Route> & {
    readonly name?: string;
  } = {}
): Route => {
  const read = route(model, name, []);
  return {
    ...read,
    maxStreams: 100,
    windows: read.windows.map((w, i) => ({
      ...w,
      remaining: (left[i] ?? 90) * 100,
      resetAt: now + (i === 0 ? 4 * hour : week),
    })),
    ...fields,
  };
};
const change = (
  read: Route,
  index: number,
  fields: Partial<Window>
): Route => ({
  ...read,
  windows: read.windows.map((w, i) => (i === index ? { ...w, ...fields } : w)),
});

const caller = { ...request.principal, maxConcurrent: 1000 };
const ask = (state: State, at: number, routes: readonly Route[], sent = 1) =>
  reserve(
    options,
    state,
    at,
    routes,
    { ...request, principal: { ...caller, expiresAt: at + hour } },
    sent === 1 ? 1 : 2
  );
/** The pool's own bookings: this many answers, ended right after the reading. */
const booked = (routes: readonly Route[], answers: number, ended = true) => {
  let state = empty;
  for (let i = 0; i < answers; i += 1) {
    const next = ask(state, now, routes);
    assert.ok(!(next instanceof RoutingError));
    ({ state } = next);
    const hold = state.active.at(-1);
    assert.ok(hold);
    if (ended) {
      state = finish(state, now, hold, { kind: "completed" }, options.pinMs);
    }
  }
  return state;
};
const wait = (state: State, at: number, routes: readonly Route[], sent = 1) => {
  const refused = ask(state, at, routes, sent);
  assert.ok(refused instanceof RoutingError);
  assert.equal(refused.reason, "capacity");
  assert.equal(refused.inventory, undefined);
  return refused.retryAfterSeconds;
};

const back = (state: State, routes: readonly Route[]) => {
  const refused = ask(state, now, routes, 2);
  assert.ok(refused instanceof RoutingError);
  return refused.backInSeconds;
};

test("an account only the pool's bookings fill comes back with the next reading", () => {
  const routes = [account([3])];
  for (const ended of [true, false]) {
    const full = booked(routes, 3, ended);
    assert.equal(wait(full, now, routes), 45);
    assert.equal(wait(full, now + 20 * second, routes), 25);
  }
});

test("the wait is never zero or in the past", () => {
  const routes = [account([3])];
  const full = booked(routes, 3);
  for (const late of [44_500, 45_000, 45_001, 59_000]) {
    assert.equal(wait(full, now + late, routes), 1);
  }
});

test("an account the provider reports as used up comes back with its reset", () => {
  assert.equal(wait(empty, now, [account([0])]), (4 * hour) / second);
  const spent = [account([0, 2])];
  assert.equal(wait(empty, now, spent), (4 * hour) / second);
});

test("one account waits for the last limit that is used up", () => {
  assert.equal(wait(empty, now, [account([0, 0])]), week / second);
  // Today's five hours are fine, so their reset would not help.
  assert.equal(wait(empty, now, [account([90, 0])]), week / second);
  // The provider's zero outlasts what the pool booked elsewhere.
  const full = booked([account([90, 3])], 3);
  assert.equal(wait(full, now, [account([0, 3])]), (4 * hour) / second);
});

test("several accounts wait for the first that is usable again", () => {
  const spent = account([0], { name: "b" });
  const filled = account([3]);
  assert.equal(wait(booked([filled], 3), now, [spent, filled]), 45);
  const empties = [account([90, 0]), spent];
  assert.equal(wait(empty, now, empties), (4 * hour) / second);
});

test("another family's empty week does not hold back a last resort", () => {
  // Opus's week is at zero. Sonnet is still served until the bookings fill it.
  const routes = [account([3, 90, 0])];
  assert.equal(wait(booked(routes, 3), now, routes), 45);
  const own = [account([3, 90, 0], { model: opus })];
  assert.equal(wait(empty, now, own), week / second);
});

test("another family's empty week is not named beside an own empty limit", () => {
  assert.equal(wait(empty, now, [account([0, 90, 0])]), (4 * hour) / second);
  const day = change(account([90, 90, 0, 0]), 3, { resetAt: now + 24 * hour });
  assert.equal(wait(empty, now, [day]), (24 * hour) / second);
});

test("a second choice names only a time by which an account is back", () => {
  const lost = account([90], { name: "b", healthy: false });
  assert.equal(back(empty, [lost]), undefined);
  const busy = [account([90], { maxStreams: 1 })];
  assert.equal(back(booked(busy, 1, false), busy), undefined);
  const filled = [account([3])];
  assert.equal(back(booked(filled, 3), filled), 45);
  assert.equal(back(booked(filled, 3), [lost, ...filled]), 45);
  assert.equal(back(empty, [account([0])]), (4 * hour) / second);
});

test("a limit without a reset time waits for the next reading", () => {
  const routes = [change(account([0]), 0, { resetAt: null })];
  assert.equal(wait(empty, now + 5 * second, routes), 40);
});

test("a resting account waits for its rest and for its limits", () => {
  const rests = (seconds: number): State => ({
    ...empty,
    cooldowns: [
      { account: "a", provider: "claude", retryAt: now + seconds * second },
    ],
  });
  assert.equal(wait(rests(30), now, [account([90])]), 30);
  assert.equal(wait(rests(30), now, [account([0])]), (4 * hour) / second);
  assert.equal(wait(rests(20_000), now, [account([0])]), 20_000);
});

test("an account without a free place or a usable reading is asked again at once", () => {
  const busy = [account([90], { maxStreams: 1 })];
  assert.equal(wait(booked(busy, 1, false), now, busy), 1);
  for (const lost of [{ healthy: false }, { connected: false }]) {
    assert.equal(wait(empty, now, [account([0], lost)], 2), 1);
  }
});

test("a paid limit still names the first period to end", () => {
  const at = now + 20 * second;
  const paid = meter(account([]), "paid", at);
  const refused = reserve(
    options,
    empty,
    at,
    [paid],
    {
      ...request,
      metered: true,
      provider: paid.provider,
      model: paid.model,
      estimate: { requests: 1, tokens: 1, micros: 101 },
    },
    1
  );
  assert.ok(refused instanceof RoutingError);
  assert.equal(refused.retryAfterSeconds, 40);
});

test("a refused caller does not wait for another family's week", () => {
  // Five hours booked full, 1% left for Opus: Sonnet waits for the reading.
  const routes = [account([3, 90, 1])];
  assert.equal(wait(booked(routes, 3), now, routes), 45);
  const spent = [account([0, 90, 0.5])];
  assert.equal(wait(empty, now, spent), (4 * hour) / second);
  const own = [account([90, 90, 0.5], { model: opus })];
  assert.equal(wait(empty, now, own), week / second);
});
