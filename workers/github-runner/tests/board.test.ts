// Whose turn the one machine is.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { test } from "vitest";

import type { Queue } from "../src/actions.ts";
import { roomFor, shown, turnOf } from "../src/board.ts";
import type { Repository, State } from "../src/board.ts";

const nothing = Effect.die("no test asks a queue");
const queue: Queue = {
  news: () => nothing,
  oneJob: () => nothing,
  remove: () => nothing,
  seenByAnybody: nothing,
  waiting: 0,
};

const repository = (change: Partial<Repository> = {}): Repository => ({
  awaiting: null,
  failing: null,
  held: null,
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

test("there is room for one job, and only where the machine is", () => {
  const now = state({ a: repository(), b: repository() }, { holder: "a" });
  assert.deepEqual(
    [
      roomFor(now, "a", true),
      roomFor(now, "b", true),
      roomFor(now, "a", false),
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
    shown(now, true).map(({ state: is, why }) => [is, why]),
    [
      ["running", null],
      ["held", "no memory"],
      ["waiting", null],
      ["failing", "GitHub is away"],
      ["starting", null],
    ]
  );
  assert.equal(shown(now, false)[1]?.state, "paused");
});
