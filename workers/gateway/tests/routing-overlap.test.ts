import assert from "node:assert/strict";

import { Effect, Redacted } from "effect";
import { spendable } from "pool-routing";
import type { Route } from "pool-routing";
import { test } from "vitest";

import {
  currentReadings,
  finish,
  recover,
  reserve,
  snapshot,
} from "../src/routing/reservations.ts";
import { prune } from "../src/routing/store.ts";
import type { Hold, State } from "../src/routing/store.ts";
import { RoutingError } from "../src/routing/types.ts";
import type { Outcome } from "../src/routing/types.ts";

const start = 1_800_000_000_000;
const minute = 60_000;
const limits = ["five-hour", "week", "family"];
const options = {
  check: Effect.void,
  inventory: Effect.succeed([]),
  pool: "test",
  key: Redacted.make("a key of this test"),
  maxAgeMs: 120_000,
  maxQueue: 1,
  maxWaitMs: 100,
  pinMs: 100,
  generation: 1,
};
const principal = {
  team: "team",
  caller: "caller",
  credential: "credential",
  expiresAt: start + 1000 * minute,
  admin: false,
  entitlements: [],
  maxConcurrent: 1000,
};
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

/** One account as the provider described it at `observedAt`, in percent. */
const read = (
  observedAt: number,
  used: number,
  names = limits,
  provider = "lab"
): Route => ({
  account: "account",
  provider,
  model: "v1",
  aliases: [],
  billing: "quota",
  healthy: true,
  connected: true,
  restriction: null,
  observedAt,
  maxStreams: 1000,
  windows: names.map((bucket) => ({
    bucket,
    unit: "basis_points",
    kind: "quota",
    shared: false,
    limit: 10_000,
    remaining: 10_000 - used * 100,
    observedAt,
    resetAt: start + 100 * minute,
    periodMs: 200 * minute,
  })),
});

const admit = (state: State, route: Route, at: number, percent = 1) => {
  const booked = reserve(
    options,
    prune(state, at, options.maxAgeMs),
    at,
    [route],
    {
      principal,
      verify: Effect.succeed(principal),
      model: route.model,
      estimate: { basis_points: percent * 100 },
    },
    1
  );
  if (booked instanceof RoutingError) {
    return booked;
  }
  const hold = booked.state.active.at(-1);
  assert.ok(hold);
  return { state: booked.state, hold };
};
const admitted = (...asked: Parameters<typeof admit>) => {
  const booked = admit(...asked);
  assert.ok(!(booked instanceof RoutingError));
  return booked;
};
const completed: Outcome = { kind: "completed", actual: { requests: 1 } };
const end = (
  state: State,
  hold: Hold,
  at: number,
  outcome: Outcome = completed
) =>
  finish(prune(state, at, options.maxAgeMs), at, hold, outcome, options.pinMs);

/** What the pool still counts on top of this reading, in percent, per limit. */
const counted = (state: State, route: Route) => {
  const view = snapshot(state);
  return route.windows.map(
    (window) =>
      (window.remaining - spendable(route.provider, window, view)) / 100
  );
};

/** Answers that begin every `every` ms and last `lasts` ms, against a provider
 * read once a minute. `use` is what one finished answer really costs. */
const load = (every: number, lasts: number, minutes: number, use: number) => {
  let state = empty;
  let finished = 0;
  let refused = 0;
  let sinceReading = 0;
  let reading = read(start, 10);
  const most = { counted: 0, overlap: 0, used: 0, entries: 0 };
  const running: { hold: Hold; until: number }[] = [];
  for (let at = start; at < start + minutes * minute; at += 100) {
    if (at > start && (at - start) % minute === 0) {
      reading = read(at, Math.min(100, 10 + finished * use));
      sinceReading = 0;
    }
    while (running[0] && running[0].until <= at) {
      const [done] = running.splice(0, 1);
      assert.ok(done);
      state = end(state, done.hold, at);
      finished += 1;
      sinceReading += 1;
    }
    if ((at - start) % every === 0) {
      const booked = admit(state, reading, at + 1);
      if (booked instanceof RoutingError) {
        refused += 1;
      } else {
        ({ state } = booked);
        running.push({ hold: booked.hold, until: at + lasts });
      }
    }
    const now = Math.max(...counted(state, reading));
    most.counted = Math.max(most.counted, now);
    most.overlap = Math.max(most.overlap, now - running.length - sinceReading);
    most.used = Math.max(most.used, 10 + finished * use + running.length * use);
    most.entries = Math.max(most.entries, state.settled.length / limits.length);
  }
  return { ...most, refused, finished };
};

test.each([
  ["short", 5600, 1000],
  ["overlapping", 5600, 38_000],
  ["long", 5600, 58_000],
  ["very long", 14_000, 600_000],
])("%s answers count only until a reading covers them", (_, every, lasts) => {
  const seen = load(every, lasts, 30, 0);
  assert.equal(seen.refused, 0);
  assert.ok(seen.finished > 80);
  // Up to eleven of them end between two readings. Joined ones add a few.
  assert.ok(seen.overlap <= 4, `${seen.overlap} counted too much`);
  assert.ok(seen.entries <= 8);
});

test("a crowded account keeps few entries and clears them with every reading", () => {
  const seen = load(700, 38_000, 10, 0);
  assert.ok(seen.entries <= 8);
  // 86 end each minute. Without a reading in between the account is full.
  assert.ok(seen.overlap <= 25, `${seen.overlap} counted too much`);
  assert.ok(seen.finished > 500);
});

test("an account that really fills up is refused before it is overspent", () => {
  const seen = load(2000, 38_000, 20, 1);
  assert.ok(seen.refused > 0);
  assert.equal(seen.used, 100);
});

test("a reading between two finishes clears the first and keeps the second", () => {
  const old = read(start, 10);
  const one = admitted(empty, old, start + 1);
  const two = admitted(one.state, old, start + 2);
  const three = admitted(two.state, old, start + 3);
  const state = end(
    end(three.state, one.hold, start + 100),
    two.hold,
    start + 200
  );
  // The third is still running. A reading at the very moment covers nothing.
  for (const [at, left] of [
    [start, 3],
    [start + 100, 3],
    [start + 101, 2],
    [start + 200, 2],
    [start + 201, 1],
  ] as const) {
    assert.deepEqual(counted(state, read(at, 10)), [left, left, left]);
  }
});

test("a turn on an old reading that ends late carries nothing a newer one covered", () => {
  const long = admitted(empty, read(start, 10), start + 1);
  const short = admitted(long.state, read(start, 10), start + 2, 5);
  let state = end(short.state, short.hold, start + 100);
  // This one knows the newer reading.
  const later = admitted(state, read(start + 200, 15), start + 201);
  state = end(later.state, later.hold, start + 300);
  state = end(state, long.hold, start + 400);
  assert.deepEqual(counted(state, read(start + 200, 15)), [2, 2, 2]);
  assert.equal(currentReadings(read(start, 10), state), false);
});

test("an older reading that arrives late admits nothing once a newer one was used", () => {
  const first = admitted(empty, read(start, 10), start + 1, 50);
  let state = end(first.state, first.hold, start + 100);
  const second = admitted(state, read(start + 200, 60), start + 201);
  assert.ok(
    admit(second.state, read(start, 10), start + 202) instanceof RoutingError
  );
  // Also when the turn that used it never reached the provider: what the older
  // reading does not cover either was not dropped, or the reading is refused.
  state = end(second.state, second.hold, start + 300, {
    kind: "never_dispatched",
  });
  assert.deepEqual(counted(state, read(start, 10)), [50, 50, 50]);
  // Another turn ends while the newer reading is in use, then that turn is taken back.
  const third = admitted(state, read(start, 10), start + 301);
  const fourth = admitted(third.state, read(start + 200, 60), start + 302);
  state = end(fourth.state, third.hold, start + 303);
  state = end(state, fourth.hold, start + 304, { kind: "never_dispatched" });
  assert.deepEqual(counted(state, read(start + 200, 60)), [1, 1, 1]);
  assert.ok(admit(state, read(start, 10), start + 305) instanceof RoutingError);
});

test("answers cut off by a crash count until a reading after the recovery", () => {
  const reading = read(start, 10);
  const one = admitted(empty, reading, start + 1, 2);
  const two = admitted(one.state, reading, start + 2, 3);
  const three = admitted(two.state, reading, start + 3, 4);
  const state = recover(
    end(three.state, one.hold, start + 100),
    start + 500,
    2
  );
  assert.deepEqual(state.active, []);
  assert.deepEqual(counted(state, reading), [9, 9, 9]);
  assert.deepEqual(counted(state, read(start + 101, 10)), [7, 7, 7]);
  assert.deepEqual(counted(state, read(start + 500, 10)), [7, 7, 7]);
  assert.deepEqual(counted(state, read(start + 501, 10)), [0, 0, 0]);
});

test("each limit keeps its own turns when models count against different ones", () => {
  const all = admitted(empty, read(start, 10), start + 1, 2);
  const some = admitted(
    all.state,
    read(start, 10, limits.slice(0, 2)),
    start + 2,
    3
  );
  const state = end(
    end(some.state, some.hold, start + 100),
    all.hold,
    start + 200
  );
  assert.deepEqual(counted(state, read(start, 10)), [5, 5, 2]);
  assert.deepEqual(counted(state, read(start + 150, 10)), [2, 2, 2]);
});

test("another provider's limit of the same name stays out of it", () => {
  const ours = admitted(empty, read(start, 10), start + 1, 2);
  const theirs = admitted(
    ours.state,
    read(start + 100, 10, limits, "other"),
    start + 101,
    3
  );
  const state = end(theirs.state, ours.hold, start + 200);
  assert.ok(currentReadings(read(start, 10), state));
  assert.deepEqual(counted(state, read(start, 10)), [2, 2, 2]);
  assert.deepEqual(
    counted(state, read(start + 100, 10, limits, "other")),
    [3, 3, 3]
  );
});

test("the last entry of a limit holds the whole amount at the latest time", () => {
  // An earlier release keeps only that one when it settles.
  let state = empty;
  for (let turn = 1; turn <= 30; turn += 1) {
    const booked = admitted(state, read(start, 10), start + turn * 10);
    state = end(booked.state, booked.hold, start + turn * 10 + 5);
  }
  for (const bucket of limits) {
    const entries = state.settled.filter((entry) => entry.bucket === bucket);
    assert.equal(entries.length, 8);
    assert.equal(entries.at(-1)?.amount, 3000);
    assert.equal(entries.at(-1)?.settledAt, start + 305);
  }
});

test("wherever a reading falls, it leaves at most a quarter too much", () => {
  let state = empty;
  for (let turn = 1; turn <= 80; turn += 1) {
    const booked = admitted(state, read(start, 10), start + turn * 10);
    state = end(booked.state, booked.hold, start + turn * 10);
  }
  for (let turn = 1; turn <= 80; turn += 1) {
    for (const amount of counted(state, read(start + turn * 10 + 1, 10))) {
      const over = amount - (80 - turn);
      assert.ok(over >= 0 && over <= 20, `${over} after turn ${turn}`);
    }
  }
});

test("a turn from before the newest known reading goes with the next one", () => {
  const old = admitted(empty, read(start, 10), start + 1);
  // It ends after a reading that no turn has used yet.
  let state = end(old.state, old.hold, start + 200);
  for (let turn = 1; turn <= 8; turn += 1) {
    const booked = admitted(state, read(start + 100, 10), start + 300 + turn);
    state = end(booked.state, booked.hold, start + 300 + turn);
  }
  assert.deepEqual(counted(state, read(start + 100, 10)), [9, 9, 9]);
  assert.deepEqual(counted(state, read(start + 201, 10)), [8, 8, 8]);
});

test("the one sum an earlier release stored goes with the next reading", () => {
  const first = admitted(empty, read(start, 10), start + 1, 40);
  const old = end(first.state, first.hold, start + 100);
  assert.equal(old.settled.length, limits.length);
  const next = admitted(old, read(start, 10), start + 101);
  const state = end(next.state, next.hold, start + 300);
  assert.deepEqual(counted(state, read(start + 100, 10)), [41, 41, 41]);
  assert.deepEqual(counted(state, read(start + 200, 50)), [1, 1, 1]);
});

test("a database clock set back holds nothing in the future", () => {
  const reading = read(start, 10);
  const one = admitted(empty, reading, start + 1);
  const two = admitted(one.state, reading, start + 2);
  const ahead = end(two.state, one.hold, start + 50_000);
  const state = end(ahead, two.hold, start + 1000);
  assert.deepEqual(counted(state, reading), [2, 2, 2]);
  assert.deepEqual(counted(state, read(start + 1001, 10)), [0, 0, 0]);
});

// A Lehmer generator, so a failing seed fails again.
const random = (seed: number) => {
  let state = seed + 1;
  return () => {
    state = (state * 48_271) % 2_147_483_647;
    return state / 2_147_483_647;
  };
};

/** Every booking on its own, for as long as the test runs. */
interface Turn {
  readonly percent: number;
  readonly names: readonly string[];
}
interface Exact extends Turn {
  readonly at: number;
}
const sum = (bookings: readonly { readonly percent: number }[]) =>
  bookings.reduce((total, { percent }) => total + percent, 0);

const since = (bookings: readonly Exact[], time: number) =>
  bookings.filter(({ at }) => at >= time);

/** What each limit counts beyond the exact sum, if this reading may be used.
 * `spendable` stops at an empty account. */
const excess = (
  state: State,
  observedAt: number,
  now: number,
  turns: readonly Turn[]
) => {
  const route = read(observedAt, 0);
  if (observedAt < now - options.maxAgeMs || !currentReadings(route, state)) {
    return [];
  }
  return counted(state, route).map((amount, index) => {
    const own = turns.filter(({ names }) =>
      names.includes(limits[index] ?? "")
    );
    return amount - Math.min(100, sum(own));
  });
};

const compare = (seed: number, busy: number, often: number) => {
  const draw = random(seed);
  const pick = (n: number) => Math.floor(draw() * n);
  let state = empty;
  let now = start;
  let peaks: Exact[] = [];
  let readings = [start];
  const running = new Map<string, Turn & { readonly hold: Hold }>();
  const done: Exact[] = [];
  const outcomes: readonly Outcome[] = [
    completed,
    completed,
    completed,
    { kind: "interrupted" },
    { kind: "never_dispatched" },
    { kind: "rejected", retryAfterSeconds: 1 },
  ];
  const tally = { compared: 0, over: 0 };
  for (let step = 0; step < 600; step += 1) {
    now += pick(busy);
    const chance = draw();
    if (chance < often) {
      readings = [...readings, now].slice(-4);
    } else if (chance < 0.5) {
      // Usually on the newest reading, sometimes on one that is late.
      const observedAt = readings.at(draw() < 0.8 ? -1 : -1 - pick(4));
      if (observedAt !== undefined) {
        const percent = 1 + pick(3);
        // Some models have one limit less.
        const names = limits.slice(0, draw() < 0.6 ? 3 : 2);
        const booked = admit(state, read(observedAt, 0, names), now, percent);
        if (!(booked instanceof RoutingError)) {
          ({ state } = booked);
          running.set(booked.hold.id, { hold: booked.hold, percent, names });
        }
      }
    } else if (chance < 0.99) {
      const turn = [...running.values()].at(pick(running.size));
      const outcome = outcomes[pick(outcomes.length)];
      if (turn && outcome) {
        state = end(state, turn.hold, now, outcome);
        running.delete(turn.hold.id);
        if (outcome.kind === "completed" || outcome.kind === "interrupted") {
          done.push({ ...turn, at: now });
        }
      }
    } else {
      state = recover(
        prune(state, now, options.maxAgeMs),
        now,
        state.generation + 1
      );
      for (const turn of running.values()) {
        done.push({ ...turn, at: now });
      }
      running.clear();
    }
    assert.ok(state.settled.length <= 8 * limits.length);
    peaks = [
      ...since(peaks, now - options.maxAgeMs),
      {
        names: limits,
        at: now,
        percent: Math.max(0, ...state.settled.map((c) => c.amount)) / 100,
      },
    ];
    const most = Math.max(...peaks.map(({ percent }) => percent)) / 4;
    for (const observedAt of readings) {
      const turns = [...running.values(), ...since(done, observedAt)];
      for (const over of excess(state, observedAt, now, turns)) {
        assert.ok(over >= 0, `seed ${seed} step ${step}: ${over} too little`);
        assert.ok(over <= most, `seed ${seed} step ${step}: ${over} too much`);
        tally.compared += 1;
        tally.over += over > 0 ? 1 : 0;
      }
    }
  }
  return tally;
};

test.each([
  ["busy", 300, 0.06],
  ["crowded", 300, 0.015],
  ["steady", 3000, 0.06],
  ["quiet", 20_000, 0.06],
])(
  "never counts less than every booking kept on its own: %s",
  (_, busy, often) => {
    const seen = Array.from({ length: 50 }, (__, seed) =>
      compare(seed, busy, often)
    );
    const total = (key: "compared" | "over") =>
      seen.reduce((all, tally) => all + tally[key], 0);
    assert.ok(total("compared") > 10_000);
    // Joined entries are the exception, not the rule.
    assert.ok(
      total("over") < total("compared") / 4,
      `${total("over")} of ${total("compared")} counted too much`
    );
  }
);
