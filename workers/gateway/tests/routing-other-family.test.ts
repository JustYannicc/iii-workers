// A nearly empty week of one Claude model family and requests for the others.
import assert from "node:assert/strict";

import type { Route } from "pool-routing";
import { test } from "vitest";

import { replay } from "../src/routing/replay.ts";
import {
  finish,
  reservationValid,
  reserve,
} from "../src/routing/reservations.ts";
import type { State } from "../src/routing/store.ts";
import { RoutingError } from "../src/routing/types.ts";
import { now, options, opus, request, route, sonnet } from "./claude-routes.ts";

const fable = "claude-fable-5-2";
const free: State = {
  generation: 1,
  keyId: "key",
  revision: 0,
  exclusions: [],
  active: [],
  settled: [],
  pins: [],
  cooldowns: [],
};
const principal = { ...request.principal, maxConcurrent: 100 };

/** An account with 90% left everywhere except in the weeks named here. */
const account = (
  model: string,
  weeks: Readonly<Record<string, number>>,
  name = "a"
): Route => {
  const full = route(model, name, []);
  const [, week] = full.windows;
  assert.ok(week);
  return {
    ...full,
    maxStreams: 20,
    windows: [
      ...full.windows,
      { ...week, bucket: `${name}-seven_day_fable` },
    ].map((w) => ({
      ...w,
      remaining: weeks[w.bucket.slice(name.length + 1)] ?? w.remaining,
    })),
  };
};

const admit = (routes: readonly Route[], state: State) => {
  const result = reserve(
    options,
    state,
    now,
    routes,
    { ...request, principal, sessionId: undefined },
    1
  );
  return result instanceof RoutingError ? undefined : result;
};

/** How many of ten requests that arrive at once get an account. */
const atOnce = (routes: readonly Route[]) => {
  let state = free;
  const accounts: string[] = [];
  for (let i = 0; i < 10; i += 1) {
    const result = admit(routes, state);
    if (result) {
      ({ state } = result);
      accounts.push(result.ticket.account);
    }
  }
  return accounts;
};

/** The same ten one after another, all before the next reading. */
const inTurn = (routes: readonly Route[]) => {
  let state = free;
  let served = 0;
  for (let i = 0; i < 10; i += 1) {
    const result = admit(routes, state);
    const hold = result?.state.active[0];
    if (result && hold) {
      served += 1;
      state = finish(
        result.state,
        now,
        hold,
        { kind: "completed" },
        options.pinMs
      );
    }
  }
  return served;
};

for (const [model, week] of [
  [opus, "seven_day_fable"],
  [sonnet, "seven_day_opus"],
  [fable, "seven_day_sonnet"],
] as const) {
  for (const left of [100, 500]) {
    test(`${model} runs freely with ${left / 100}% left in ${week}`, () => {
      const routes = [account(model, { [week]: left })];
      assert.equal(atOnce(routes).length, 10);
      assert.equal(inTurn(routes), 10);
    });
  }
}

test("another family's nearly empty week does not lower an account's rank", () => {
  const nearly = account(opus, { seven_day_fable: 100 }, "a");
  const emptier = account(opus, { seven_day: 5000 }, "b");
  assert.equal(atOnce([nearly, emptier])[0], "a");
});

/** A plan with nothing but the five hours and a week of Fable. */
const seat = (model: string, left: number): Route => {
  const full = account(model, { seven_day_fable: left });
  return {
    ...full,
    noWeek: true,
    windows: full.windows.filter(({ bucket }) =>
      /(?:five_hour|fable)$/u.test(bucket)
    ),
  };
};

test("a seat without a common week follows the same rule", () => {
  for (const left of [100, 500]) {
    assert.equal(atOnce([seat(opus, left)]).length, 10);
    assert.equal(inTurn([seat(opus, left)]), 10);
    assert.equal(atOnce([seat(fable, left)]).length, left / 100);
  }
  const open = seat(opus, 100);
  const hold = admit([open], free)?.state.active[0];
  assert.ok(hold);
  const passes = (read: Route) =>
    reservationValid(read, hold, free, now, options.maxAgeMs);
  assert.equal(passes(open), true);
  assert.equal(passes(account(opus, {})), false);
  // Without the proxy's proof nothing is served at all.
  const { noWeek: _proof, ...bare } = seat(opus, 100);
  assert.equal(atOnce([bare]).length, 0);
});

test("a family's own week still binds it", () => {
  const routes = [account(fable, { seven_day_fable: 100 })];
  assert.equal(atOnce(routes).length, 1);
  assert.equal(inTurn(routes), 1);
});

test("a shared subscription and an unknown model keep every limit", () => {
  const nearly = account(opus, { seven_day_fable: 100 });
  const shared = {
    ...nearly,
    windows: nearly.windows.map((w) => ({ ...w, shared: true })),
  };
  for (const strict of [shared, { ...nearly, model: "claude-opus-9" }]) {
    assert.equal(atOnce([strict]).length, 1);
    assert.equal(inTurn([strict]), 1);
  }
});

test("the limits every model has in common still bind", () => {
  for (const name of [
    "five_hour",
    "seven_day",
    "seven_day_oauth_apps",
    "seven_day_cowork",
  ]) {
    assert.equal(atOnce([account(opus, { [name]: 100 })]).length, 1, name);
  }
});

test("a replay charges the limits a request books, also for a reset later on", () => {
  const read = account(opus, { seven_day_fable: 500 });
  const turns = Array.from({ length: 10 }, (_, i) => ({
    at: now + i,
    waitMs: 0,
    durationMs: 1000,
    team: "team",
    input: 1,
    reusable: 0,
    estimate: request.estimate,
    actual: request.estimate,
    routes: [read],
  }));
  const { lost, teams } = replay(turns, now + 4_000_000, 60_000, 300_000);
  assert.equal(teams[0]?.served, 10);
  const unused = new Map(lost.map((w) => [w.bucket, w.unused]));
  assert.equal(unused.get("a-seven_day"), 8000);
  assert.equal(unused.get("a-seven_day_fable"), 500);
});
