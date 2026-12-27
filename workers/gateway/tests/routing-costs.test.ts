import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import { testLayer } from "iii-effect";
import { layer as sqlLayer } from "iii-effect-adapters/sql-client";
import type { Route } from "pool-routing";
import { test } from "vitest";

import { copiedCosts, learnCosts } from "../src/routing/costs.ts";
import {
  dispatchLimit,
  finish,
  reservationValid,
  reserve,
} from "../src/routing/reservations.ts";
import { routerWithStore } from "../src/routing/router.ts";
import type { State } from "../src/routing/store.ts";
import { RoutingError } from "../src/routing/types.ts";
import type { Outcome } from "../src/routing/types.ts";
import { teamAvailability } from "../src/team/team-availability.ts";
import { now, options, opus, request, route, sonnet } from "./claude-routes.ts";
import { meter } from "./routing-meter.ts";
import { replayStore } from "./routing-shadow.ts";

const most = 100;
const second = 1000;
const hour = 3_600_000;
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

interface Left {
  /** Percent left on the five hours, the week, then Opus's and Sonnet's. */
  readonly left: readonly number[];
  readonly resetAt?: number;
  readonly name?: string;
  readonly model?: string;
}
const read = (
  at: number,
  { left, resetAt = now + 4 * hour, name = "a", model = sonnet }: Left
): Route => {
  const base = route(model, name, []);
  return {
    ...base,
    maxStreams: 100,
    observedAt: at,
    windows: base.windows.map((w, i) => ({
      ...w,
      observedAt: at,
      remaining: (left[i] ?? 90) * 100,
      resetAt: i === 0 ? resetAt : now + 100 * hour,
    })),
  };
};
const five = (r: Route) => {
  const [window] = r.windows;
  assert.ok(window);
  return window;
};

const held = (costs: ReturnType<typeof learnCosts>, r: Route, at: number) => {
  const booked = reserve(
    { ...options, costs },
    empty,
    at,
    [r],
    {
      ...request,
      principal: { ...request.principal, expiresAt: at + hour },
      estimate: { basis_points: most },
    },
    1
  );
  assert.ok(!(booked instanceof RoutingError));
  const [hold] = booked.state.active;
  assert.ok(hold);
  return { hold, state: booked.state };
};

/** Readings 45 seconds apart, with this many whole answers after each. */
const learn = (
  steps: readonly (Left & { readonly answers: number })[],
  costs = learnCosts(most)
) => {
  let last = read(now, { left: [] });
  for (const [i, step] of steps.entries()) {
    const at = now + i * 45 * second;
    last = read(at, step);
    costs.read([last]);
    for (let n = 0; n < step.answers; n += 1) {
      const { hold } = held(costs, read(at, { ...step, left: [] }), at);
      costs.answered(hold, at + 10 * second);
    }
  }
  return { costs, last, booked: costs.cost(last, five(last)) };
};

test("a request books the most until the readings tell more", () => {
  assert.equal(learn([{ left: [50], answers: 60 }]).booked, most);
  const quiet = { left: [40], answers: 0 };
  assert.equal(learn([{ left: [50], answers: 0 }, quiet]).booked, most);
});

test("a cost is what was used, and one percent for rounding, per answer", () => {
  const { booked, costs, last } = learn([
    { left: [50, 80], answers: 50 },
    { left: [36, 70], answers: 0 },
  ]);
  assert.equal(booked, 30);
  const [, week] = last.windows;
  assert.ok(week);
  assert.equal(costs.cost(last, week), 22);
});

test("a cost never passes the most, however expensive answers look", () => {
  for (const left of [40, 0]) {
    const steps = [
      { left: [50], answers: 3 },
      { left: [left], answers: 0 },
    ];
    assert.equal(learn(steps).booked, most);
  }
  const steps = [
    { left: [50], answers: 50 },
    { left: [40], answers: 0 },
  ];
  assert.equal(learn(steps, learnCosts(7)).booked, 7);
});

test("no cost is learned below a tenth of the most", () => {
  const steps = Array.from({ length: 9 }, (_, i) => ({
    left: [50 - Math.floor(i / 4)],
    answers: 50,
  }));
  assert.equal(learn(steps).booked, 10);
});

test("figures that stand still count only answers they had time to show", () => {
  const still = (answers: number, readings: number) =>
    learn(
      Array.from({ length: readings }, (_, i) => ({
        left: [50],
        answers: i === 0 ? answers : 0,
      }))
    ).booked;
  // The answers ended 35 and 80 seconds before the newest reading.
  assert.equal(still(50, 2), most);
  assert.equal(still(4, 3), 25);
  assert.equal(still(50, 3), 10);
  // Late figures arrive all at once and count for the newest answers.
  const late = Array.from({ length: 6 }, () => ({ left: [50], answers: 50 }));
  assert.equal(learn([...late, { left: [30], answers: 0 }]).booked, 42);
});

test("a refill between two readings never teaches zero or less", () => {
  const refill = { resetAt: now + 5 * hour, answers: 0 };
  assert.equal(
    learn([
      { left: [5], answers: 50 },
      { left: [100], ...refill },
    ]).booked,
    most
  );
  // Refilled and used again to the same figure. Only the reset time shows it.
  assert.equal(
    learn([
      { left: [60], answers: 50 },
      { left: [60, 70], ...refill },
    ]).booked,
    most
  );
  const across = [
    { left: [50], answers: 50 },
    { left: [40], answers: 50 },
    { left: [98], resetAt: now + 5 * hour, answers: 25 },
    { left: [94], resetAt: now + 5 * hour, answers: 0 },
  ];
  // Ten percent before the refill, then four after it. Each part can hide one
  // more, and the 50 answers that ran across the refill count for neither.
  assert.equal(learn(across.slice(0, 3)).booked, 22);
  assert.equal(learn(across).booked, 22);
});

const reset = (i: number, left: number, resetAt: number | null) => {
  const full = read(now + i * 45 * second, { left: [left] });
  const windows = full.windows.map((w, n) => (n === 0 ? { ...w, resetAt } : w));
  return { ...full, windows };
};

test("a reset time that appears or disappears counts as a refill", () => {
  const costs = learnCosts(most);
  const first = reset(0, 50, now + 4 * hour);
  costs.read([first]);
  const { hold } = held(costs, first, now);
  for (let n = 0; n < 50; n += 1) {
    costs.answered(hold, now + second);
  }
  const later = reset(1, 40, null);
  costs.read([later]);
  assert.equal(costs.cost(later, five(later)), most);
});

test.each([
  ["with a date on every limit", now + 100 * hour],
  ["with an unused limit that has no date", null],
])("another subscription in the same place starts unknown, %s", (_, week) => {
  const { costs, last } = cheap();
  const later = (steps: number, moved: number): Route => {
    const at = last.observedAt + steps * 45 * second;
    return {
      ...last,
      observedAt: at,
      windows: last.windows.map((w, i) => {
        const resetAt = i === 2 ? week : w.resetAt;
        return {
          ...w,
          observedAt: at,
          resetAt: resetAt === null ? null : resetAt + moved,
        };
      }),
    };
  };
  const same = later(1, 0);
  costs.read([same]);
  assert.equal(costs.cost(same, five(same)), 30);
  const other = later(2, hour);
  costs.read([other]);
  assert.equal(costs.cost(other, five(other)), most);
});

test("a busy account whose figure stands still does not forget", () => {
  for (const answers of [49, 64, 200]) {
    const steps = Array.from({ length: 8 }, () => ({ left: [50], answers }));
    assert.deepEqual(
      [4, 5, 6, 7, 8].map((n) => learn(steps.slice(0, n)).booked),
      [10, 10, 10, 10, 10]
    );
  }
});

test("a figure that a provider corrects by a percent keeps what is known", () => {
  const single = (at: number, left: number): Route => {
    const full = read(at, { left: [left] });
    return { ...full, windows: full.windows.slice(0, 1) };
  };
  const costs = learnCosts(most);
  const first = single(now, 50);
  costs.read([first]);
  const { hold } = held(costs, read(now, { left: [50] }), now);
  for (let n = 0; n < 50; n += 1) {
    costs.answered(hold, now + second);
  }
  costs.read([single(now + 45 * second, 40)]);
  const corrected = single(now + 90 * second, 41);
  costs.read([corrected]);
  assert.equal(costs.cost(corrected, five(corrected)), 22);
});

/** What a request books once 50 answers left this much of 90 percent. */
const bookedAfter = (left: number) =>
  learn([
    { left: [90], answers: 50 },
    { left: [left], answers: 0 },
  ]).booked;

test("use outside the pool only leads back towards the most", () => {
  assert.deepEqual([90, 85, 70, 10].map(bookedAfter), [most, 12, 42, most]);
});

test("bigger requests show in the newest answers", () => {
  const small = { left: [80], answers: 50 };
  const steps = [small, { left: [79], answers: 10 }];
  assert.equal(learn([...steps, { left: [78], answers: 0 }]).booked, 10);
  assert.equal(learn([...steps, { left: [75], answers: 0 }]).booked, 40);
  assert.equal(learn([...steps, { left: [69], answers: 0 }]).booked, most);
});

test("each model pays for all use of the account", () => {
  const costs = learnCosts(most);
  const first = read(now, { left: [50] });
  costs.read([first]);
  for (const [model, answers] of [
    [sonnet, 50],
    [opus, 10],
  ] as const) {
    const { hold } = held(costs, read(now, { left: [], model }), now);
    for (let n = 0; n < answers; n += 1) {
      costs.answered(hold, now + second);
    }
  }
  const later = read(now + 45 * second, { left: [40] });
  costs.read([later]);
  assert.equal(costs.cost(later, five(later)), 22);
  assert.equal(costs.cost({ ...later, model: opus }, five(later)), most);
});

test("an answer counts only if it ran between the readings", () => {
  const costs = learnCosts(most);
  const at = (i: number, left: number) =>
    read(now + i * 45 * second, { left: [left] });
  const before = held(costs, at(0, 50), now).hold;
  costs.read([at(1, 50)]);
  const between = held(costs, at(1, 50), now + 46 * second).hold;
  for (let n = 0; n < 50; n += 1) {
    costs.answered(before, now + 60 * second);
    costs.answered(between, now + 90 * second);
  }
  const later = at(2, 40);
  costs.read([later]);
  assert.equal(costs.cost(later, five(later)), most);
  const last = at(3, 40);
  costs.read([last]);
  assert.equal(costs.cost(last, five(last)), 22);
});

/** A request takes 0.3% of the five hours and at most 0.1% of the rest. */
const cheap = () =>
  learn([
    { left: [50], answers: 50 },
    { left: [40], answers: 0 },
    { left: [36], answers: 0 },
  ]);

test("a ticket books each limit's own cost and still passes the last check", () => {
  const { costs, last } = cheap();
  const at = last.observedAt;
  const { hold, state } = held(costs, last, at);
  // Nothing on the week of Opus: the request is for Sonnet.
  assert.deepEqual(
    hold.estimates.map(({ amount }) => amount),
    [30, 10, 10, 10, 10]
  );
  assert.ok(
    reservationValid(last, hold, state, at, options.maxAgeMs, [], costs)
  );
  const done: Outcome = { kind: "completed" };
  const after = finish(state, at, hold, done, options.pinMs);
  assert.deepEqual(
    after.settled.map(({ amount }) => amount),
    [30, 10, 10, 10, 10]
  );
});

const admitted = (
  costs: ReturnType<typeof learnCosts> | undefined,
  routes: readonly Route[],
  at: number,
  state = empty
) =>
  reserve(
    { ...options, ...(costs && { costs }) },
    state,
    at,
    routes,
    {
      ...request,
      sessionId: undefined,
      principal: { ...request.principal, maxConcurrent: 1000 },
    },
    1
  );

/** How many requests in a row an account with this much left takes. */
const taken = (
  costs: ReturnType<typeof learnCosts> | undefined,
  left: number,
  ended: boolean
) => {
  const at = now + 90 * second;
  let state = empty;
  for (let n = 0; ; n += 1) {
    const next = admitted(costs, [read(at, { left: [left] })], at, state);
    if (next instanceof RoutingError) {
      return n;
    }
    ({ state } = next);
    const hold = state.active.at(-1);
    assert.ok(hold);
    if (ended) {
      state = finish(state, at, hold, { kind: "completed" }, options.pinMs);
    }
  }
};

test("what is left is used, and an empty account stays empty", () => {
  const { costs } = cheap();
  assert.equal(taken(undefined, 6, true), 6);
  assert.equal(taken(costs, 6, true), 20);
  assert.equal(taken(costs, 0, true), 0);
});

test("no more run at once than fit at the full estimate", () => {
  const { costs } = cheap();
  assert.equal(taken(undefined, 6, false), 6);
  assert.equal(taken(costs, 6, false), 6);
  // One request alone may use the rest.
  assert.equal(taken(costs, 0.5, false), 1);
});

/** Requests for these models in turn, none of which ends. */
const mixed = (
  costs: ReturnType<typeof learnCosts> | undefined,
  models: readonly string[],
  routes: (model: string) => readonly Route[]
) => {
  let state = empty;
  for (const model of models) {
    const next = admitted(costs, routes(model), now + 90 * second, state);
    if (!(next instanceof RoutingError)) {
      ({ state } = next);
    }
  }
  return state.active;
};
const times = (count: number, model: string) =>
  Array.from({ length: count }, () => model);

test("running answers of every model count together", () => {
  const { costs } = cheap();
  const at = now + 90 * second;
  const both = [...times(6, sonnet), ...times(5, opus)];
  const one = (model: string) => [read(at, { left: [6], model })];
  assert.equal(mixed(undefined, both, one).length, 6);
  assert.equal(mixed(costs, both, one).length, 6);
});

test("answers of a model nobody knows weigh as before in the ranking", () => {
  const { costs } = cheap();
  const at = now + 90 * second;
  const share = (known: typeof costs | undefined) => {
    const four = mixed(known, times(4, opus), (model) => [
      read(at, { left: [40, 40], model }),
    ]);
    let state: State = { ...empty, active: four };
    for (let n = 0; n < 10; n += 1) {
      const routes = [
        read(at, { left: [40, 40] }),
        read(at, { left: [38, 38], name: "b" }),
      ];
      const next = admitted(known, routes, at, state);
      assert.ok(!(next instanceof RoutingError));
      ({ state } = next);
    }
    return state.active.filter(({ account }) => account === "a").length;
  };
  assert.equal(share(costs), share(undefined));
  assert.ok(share(costs) > 4);
});

test("a ticket that lost its room at the last check counts as a limit", () => {
  const { costs, last } = cheap();
  const at = last.observedAt;
  const { hold } = held(costs, last, at);
  const state: State = { ...empty, active: [hold, { ...hold, id: "other" }] };
  const short = read(at + 1, { left: [1] });
  assert.equal(
    reservationValid(short, hold, state, at + 1, options.maxAgeMs, [], costs),
    false
  );
  assert.equal(dispatchLimit(short, state, hold, at + 1, costs), true);
  const plenty = read(at + 1, { left: [50] });
  assert.equal(dispatchLimit(plenty, state, hold, at + 1, costs), false);
});

test("a full account names the next reading, whatever fills it", () => {
  const { costs, last } = cheap();
  const at = last.observedAt;
  const routes = [read(at, { left: [2] })];
  let state = empty;
  for (let n = 0; n < 2; n += 1) {
    const next = admitted(costs, routes, at, state);
    assert.ok(!(next instanceof RoutingError));
    ({ state } = next);
  }
  const refused = admitted(costs, routes, at + 5 * second, state);
  assert.ok(refused instanceof RoutingError);
  assert.equal(refused.retryAfterSeconds, 40);
  assert.equal(refused.accountLimit, true);
});

test("accounts share requests as before, however much is known of them", () => {
  const { costs, last } = cheap();
  const at = last.observedAt;
  const shares = (known: typeof costs | undefined, a: number, b: number) => {
    const routes = [
      read(at, { left: [a, a] }),
      read(at, { left: [b, b], name: "b" }),
    ];
    let state = empty;
    for (let n = 0; n < 30; n += 1) {
      const next = admitted(known, routes, at, state);
      assert.ok(!(next instanceof RoutingError));
      ({ state } = next);
    }
    return state.active.filter(({ account }) => account === "a").length;
  };
  for (const [a, b] of [
    [50, 50],
    [30, 35],
    [60, 40],
  ] as const) {
    assert.equal(shares(costs, a, b), shares(undefined, a, b));
  }
  assert.equal(shares(costs, 50, 50), 15);
});

test("what fits only at its own cost comes after an account with room", () => {
  const { costs, last } = cheap();
  const at = last.observedAt;
  const nearly = read(at, { left: [0.5] });
  const room = read(at, { left: [2, 2], name: "b" });
  const first = admitted(costs, [nearly, room], at);
  assert.ok(!(first instanceof RoutingError));
  assert.equal(first.ticket.account, "b");
  const alone = admitted(costs, [nearly], at);
  assert.ok(!(alone instanceof RoutingError));
  assert.equal(alone.ticket.account, "a");
});

test("another account is judged by its own cost at the last check", () => {
  const { costs, last } = cheap();
  const at = last.observedAt;
  // Opus's week is empty, so Sonnet gets account a as a last resort.
  const only = read(at, { left: [46, 90, 0] });
  const { hold, state } = held(costs, only, at);
  assert.ok(hold.lastResort);
  const valid = (left: number) =>
    reservationValid(
      only,
      hold,
      state,
      at,
      options.maxAgeMs,
      [read(at, { left: [left], name: "b" })],
      costs
    );
  // Half a percent would do for account a, not for one nobody knows.
  assert.equal(valid(0.5), true);
  assert.equal(valid(1), false);
});

test("the availability check decides with the same costs", () => {
  const { costs, last } = cheap();
  const at = last.observedAt;
  const nearly = read(at, { left: [0.5] });
  const seen = (known: ReturnType<typeof costs.known>) =>
    teamAvailability(
      {
        reserve: { basisPoints: most, tokens: 1, micros: 1 },
        inactiveAccounts: [],
        maxAgeMs: options.maxAgeMs,
        costs: known,
      },
      [nearly],
      empty,
      new Set(),
      at
    );
  assert.equal(seen([])?.reason, "limits");
  const answer = seen(costs.known([nearly]));
  assert.equal(answer?.reason, "candidate");
  // Nothing about one account's use leaves with the verdict.
  assert.deepEqual(Object.keys(answer).toSorted(), ["reason", "until"]);
});

test("the availability check agrees on an account full of running answers", () => {
  const { costs } = cheap();
  const at = now + 90 * second;
  const routes = [sonnet, opus].map((model) => read(at, { left: [6], model }));
  const verdict = (known: typeof costs | undefined, running: number) => {
    const state: State = {
      ...empty,
      active: mixed(known, times(running, sonnet), () => routes.slice(0, 1)),
    };
    const admits = routes.some(
      (r) => !(admitted(known, [r], at, state) instanceof RoutingError)
    );
    const seen = teamAvailability(
      {
        reserve: { basisPoints: most, tokens: 1, micros: 1 },
        inactiveAccounts: [],
        maxAgeMs: options.maxAgeMs,
        ...(known && { costs: known.known(routes) }),
      },
      routes.map((r) => ({ ...r, aliases: [] })),
      state,
      new Set(),
      at
    );
    assert.equal(seen?.reason, admits ? "candidate" : "limits");
    return admits;
  };
  for (const known of [undefined, costs]) {
    assert.deepEqual(
      [0, 5, 6].map((running) => verdict(known, running)),
      [true, true, false]
    );
  }
});

test("a copy of the costs answers like the original", () => {
  const { costs, last } = cheap();
  const routes = [last, { ...last, model: opus }, { ...last, account: "b" }];
  const paid = meter(last, "paid", last.observedAt);
  const copy = copiedCosts(costs.known(routes), most);
  for (const r of [...routes, paid]) {
    assert.deepEqual(
      r.windows.map((w) => copy(r, w)),
      r.windows.map((w) => costs.cost(r, w))
    );
  }
});

test("paid accounts are never learned", () => {
  const costs = learnCosts(most);
  const paid = meter(read(now, { left: [] }), "paid", now);
  costs.read([paid]);
  assert.deepEqual(costs.known([paid]), []);
  for (const window of paid.windows) {
    assert.equal(costs.cost(paid, window), undefined);
  }
});

test("only a whole answer that was settled teaches", async () => {
  const learner = learnCosts(most);
  const counted: string[] = [];
  const costs: typeof learner = {
    ...learner,
    answered: (hold, at) => {
      counted.push(hold.id);
      learner.answered(hold, at);
    },
  };
  const wired = {
    ...options,
    costs,
    inventory: Effect.succeed([read(now, { left: [50] })]),
  };
  const router = routerWithStore(wired, replayStore(wired));
  const failing = Effect.fail("not written" as const);
  const outcomes: readonly Outcome[] = [
    { kind: "completed" },
    { kind: "interrupted" },
    { kind: "interrupted", failed: true },
    { kind: "never_dispatched" },
    { kind: "rejected", retryAfterSeconds: 1 },
  ];
  await Effect.runPromise(
    Effect.gen(function* settleAll() {
      yield* TestClock.setTime(now);
      const ask = router.admit(request, () => Effect.void);
      const lost = yield* ask;
      yield* Effect.flip(router.finish(lost, { kind: "completed" }, failing));
      assert.deepEqual(counted, []);
      yield* router.finish(lost, { kind: "never_dispatched" });
      for (const outcome of outcomes) {
        const ticket = yield* ask;
        yield* router.finish(ticket, outcome);
        assert.deepEqual(
          counted.splice(0),
          outcome.kind === "completed" ? [ticket.id] : []
        );
      }
    }).pipe(
      Effect.provide(
        Layer.merge(
          TestClock.layer(),
          sqlLayer().pipe(Layer.provide(testLayer()))
        )
      )
    )
  );
});
