// The source-owned level rules the stand-in answers by: a window's level from how long what is
// left lasts against the time to its reset, with hysteresis out of tight; an account's worst
// window; a provider's best account, ranked ok > tight > unknown > exhausted; and a change only
// when two consecutive quarter closes agree.
import assert from "node:assert/strict";

import { test } from "vitest";

import {
  accountLevel,
  afterClose,
  providerLevel,
  windowLevel,
} from "./differencing/level-rules.ts";
import type { Level, Published } from "./differencing/level-rules.ts";

const HOUR = 3_600_000;

/** A window whose remaining lasts `lasts` at its average draw, `toReset` before its reset. */
const lasting = (lasts: number, toReset: number) =>
  ({
    // 1 drawn over an hour: an average draw of 1 per hour, so remaining in hours is T.
    drawn: 1,
    kind: "active",
    remaining: lasts / HOUR,
    sinceReset: HOUR,
    toReset,
  }) as const;

test("a window: exhausted when nothing is left or it runs out within a minute before its reset", () => {
  assert.equal(
    windowLevel({
      drawn: 5,
      kind: "active",
      remaining: 0,
      sinceReset: HOUR,
      toReset: HOUR,
    }),
    "exhausted"
  );
  assert.equal(windowLevel(lasting(30_000, HOUR)), "exhausted");
  // Runs out within a minute, but only after the reset: not short.
  assert.equal(windowLevel(lasting(30_000, 10_000)), "ok");
});

test("a window: tight when it runs out before its reset within 48 hours, else ok", () => {
  assert.equal(windowLevel(lasting(2 * HOUR, 3 * HOUR)), "tight");
  assert.equal(windowLevel(lasting(47 * HOUR, 72 * HOUR)), "tight");
  assert.equal(windowLevel(lasting(49 * HOUR, 72 * HOUR)), "ok");
  assert.equal(windowLevel(lasting(4 * HOUR, 3 * HOUR)), "ok");
});

test("a window: no draw yet, a first-use window not open, and stale evidence", () => {
  assert.equal(
    windowLevel({
      drawn: 0,
      kind: "active",
      remaining: 5,
      sinceReset: HOUR,
      toReset: HOUR,
    }),
    "ok"
  );
  assert.equal(windowLevel({ kind: "idle" }), "ok");
  assert.equal(windowLevel({ kind: "stale" }), "unknown");
});

test("leaving tight needs T over 1.25 times the time to the reset, or over 60 hours", () => {
  // T a little over R: ok from ok, but tight stays tight.
  const justOver = lasting(3.3 * HOUR, 3 * HOUR);
  assert.equal(windowLevel(justOver, "ok"), "ok");
  assert.equal(windowLevel(justOver, "tight"), "tight");
  // Over 1.25 R: tight leaves.
  assert.equal(windowLevel(lasting(3.8 * HOUR, 3 * HOUR), "tight"), "ok");
  // Over 48 hours but under 1.25 R and 60 hours: tight stays; over 60 hours it leaves.
  assert.equal(windowLevel(lasting(50 * HOUR, 45 * HOUR), "tight"), "tight");
  assert.equal(windowLevel(lasting(61 * HOUR, 55 * HOUR), "tight"), "ok");
});

test("an account is its worst window, a provider its best account, and an account with no evidence keeps the provider off exhausted", () => {
  assert.equal(accountLevel(["ok", "tight"]), "tight");
  assert.equal(accountLevel(["ok", "exhausted", "unknown"]), "exhausted");
  assert.equal(accountLevel([]), "unknown");
  const cases: [readonly Level[], Level][] = [
    [["exhausted", "ok"], "ok"],
    [["exhausted", "tight", "unknown"], "tight"],
    [["exhausted", "unknown"], "unknown"],
    [["exhausted", "exhausted"], "exhausted"],
    // An account with no evidence at all is unknown.
    [["exhausted", accountLevel([])], "unknown"],
  ];
  for (const [accounts, expected] of cases) {
    assert.equal(providerLevel(accounts), expected, accounts.join(","));
  }
});

/** The published level after each close, for a run of candidates. */
const run = (candidates: readonly Level[]) => {
  let state: Published | undefined;
  return candidates.map((candidate) => {
    state = afterClose(state, candidate);
    return state.level;
  });
};

test("a change needs two consecutive closes that agree: a single quarter that would change the level changes nothing", () => {
  assert.deepEqual(run(["ok", "tight", "ok", "ok"]), ["ok", "ok", "ok", "ok"]);
  assert.deepEqual(run(["ok", "tight", "tight", "ok"]), [
    "ok",
    "ok",
    "tight",
    "tight",
  ]);
  // Two different changes in a row agree with neither.
  assert.deepEqual(run(["ok", "tight", "exhausted", "ok"]), [
    "ok",
    "ok",
    "ok",
    "ok",
  ]);
});
