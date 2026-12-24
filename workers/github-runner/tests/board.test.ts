// Whose turn the one machine is.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { test } from "vitest";

import type { Queue } from "../src/actions.ts";
import { countsOf, restOf, roomFor, shown, turnOf } from "../src/board.ts";
import type { Repository, State } from "../src/board.ts";

const nothing = Effect.die("no test asks a queue");
const queue: Queue = {
  counts: { running: 0, waiting: 0 },
  news: () => nothing,
  oneJob: () => nothing,
  remove: () => nothing,
  seenByAnybody: nothing,
};

const repository = (change: Partial<Repository> = {}): Repository => ({
  awaiting: null,
  failing: null,
  held: null,
  inheritedUntil: 0,
  lastJob: null,
  notBefore: 0,
  over: new Set(),
  pause: 30_000,
  queue,
  servedAt: 0,
  waiting: 1,
  ...change,
});
const state = (
  repositories: Readonly<Record<string, Repository>>,
  change: Partial<State> = {}
): State => ({
  freeAt: 0,
  holder: null,
  machineFrom: 0,
  machinePause: 30_000,
  machineWhy: null,
  repositories: new Map(Object.entries(repositories)),
  ...change,
});

test("whoever waited longest goes first, and a busy one does not go twice in a row", () => {
  const both = {
    a: repository({ servedAt: 900 }),
    b: repository({ servedAt: 100 }),
  };
  assert.equal(turnOf(state(both), 1000), "b");
  // b has been given no job yet: it had no room while a had the machine.
  const alone = { ...both, b: repository({ waiting: 0 }) };
  assert.equal(turnOf(state(alone, { freeAt: 900 }), 1000), null);
  assert.equal(turnOf(state(alone, { freeAt: 900 }), 6000), "a");
  // With nobody else there is nothing to wait for.
  const only = { a: repository({ servedAt: 900 }) };
  assert.equal(turnOf(state(only, { freeAt: 900 }), 900), "a");
});

test("nobody goes while the machine is taken, resting, or nothing waits", () => {
  const { a } = { a: repository() };
  assert.equal(turnOf(state({ a }, { holder: "b" }), 1000), null);
  assert.equal(turnOf(state({ a }, { machineFrom: 2000 }), 1000), null);
  assert.equal(turnOf(state({ a }, { machineFrom: 2000 }), 2000), "a");
  for (const change of [
    { waiting: 0 },
    { queue: null },
    { notBefore: 2000 },
    { awaiting: { name: "r1", until: 2000 } },
  ]) {
    assert.equal(turnOf(state({ a: repository(change) }), 1000), null);
  }
  const over = { awaiting: { name: "r1", until: 2000 }, over: new Set(["r1"]) };
  assert.equal(turnOf(state({ a: repository(over) }), 1000), "a");
});

test("machines that can't start yet are tried less and less often, at most every five minutes", () => {
  let now = state({}, {});
  const pauses = [1, 2, 3, 4, 5, 6].map(() => {
    const rest = restOf(now, 1000, "too little memory");
    now = { ...now, ...rest };
    return (rest.machineFrom - 1000) / 1000;
  });
  assert.deepEqual(pauses, [30, 60, 120, 240, 300, 300]);
});

test("there is room for one job, and only where the machine is", () => {
  const now = state({ a: repository(), b: repository() }, { holder: "a" });
  assert.deepEqual(
    [
      roomFor(now, "a", { now: 1000, takeJobs: true }),
      roomFor(now, "b", { now: 1000, takeJobs: true }),
      roomFor(now, "a", { now: 1000, takeJobs: false }),
    ],
    [1, 0, 0]
  );
});

test("a running job is shown as running, whatever else is wrong", () => {
  const now = state(
    {
      a: repository({ failing: "GitHub is away", queue: null }),
      b: repository({ held: "no memory" }),
      c: repository({ held: "no memory", waiting: 0 }),
      d: repository({ failing: "GitHub is away" }),
      e: repository({ queue: null }),
    },
    { holder: "a" }
  );
  assert.deepEqual(
    shown(now, true, 1000).map(({ state: is, why }) => [is, why]),
    [
      ["running", null],
      ["held", "no memory"],
      ["waiting", null],
      ["failing", "GitHub is away"],
      ["starting", null],
    ]
  );
  assert.equal(shown(now, false, 1000)[1]?.state, "paused");
});

const whyOf = (now: State) =>
  shown(now, true, 1000).map((row) => [row.state, row.why]);

test("whoever waits hears its own reason first, then the machine's, and neither while a job runs", () => {
  const resting = { machineWhy: "too little memory" };
  const a = repository({ held: "its own reason", waiting: 1 });
  const b = repository({ waiting: 1 });
  assert.deepEqual(whyOf(state({ a, b }, resting)), [
    ["held", "its own reason"],
    ["held", "too little memory"],
  ]);
  assert.deepEqual(whyOf(state({ a: b, b }, { ...resting, holder: "a" })), [
    ["running", null],
    ["waiting", null],
  ]);
});

test("a job from before a restart keeps the machine, until GitHub or the clock says otherwise", () => {
  const old = { inheritedUntil: 5000, waiting: 0 };
  const now = state({ a: repository(old), b: repository() });
  assert.equal(turnOf(now, 1000), null);
  assert.deepEqual(
    ["a", "b"].map((name) => roomFor(now, name, { now: 1000, takeJobs: true })),
    [1, 0]
  );
  assert.deepEqual(
    shown(now, true, 1000).map(({ state: is }) => is),
    ["running", "waiting"]
  );
  assert.equal(turnOf(now, 5000), "b");
  // Nobody listens for its end any more: it holds nobody up, and why is shown.
  const alone = { ...old, failing: "The repository is public", queue: null };
  const deaf = state({ a: repository(alone), b: repository() });
  assert.equal(turnOf(deaf, 1000), "b");
  assert.equal(shown(deaf, true, 1000)[0]?.state, "failing");
  const known = repository(old);
  assert.equal(countsOf(known, { running: 0, waiting: 1 }).inheritedUntil, 0);
  assert.equal(
    countsOf(known, { running: 1, waiting: 0 }).inheritedUntil,
    5000
  );
});

test("a cancelled job leaves no pause for the next one", () => {
  const held = repository({ held: "x", notBefore: 9000, pause: 240_000 });
  assert.deepEqual(countsOf(held, { running: 0, waiting: 0 }), {
    held: null,
    inheritedUntil: 0,
    notBefore: 0,
    pause: 30_000,
    waiting: 0,
  });
  assert.equal(countsOf(held, { running: 0, waiting: 1 }).pause, undefined);
});
