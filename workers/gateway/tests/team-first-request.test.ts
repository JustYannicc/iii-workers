// When a member's first request came must not show through gateway::team::health. A window that
// starts on first use publishes no next reset; a calendar window's depends on the calendar only.
// Two histories that differ only in one member's first request time, on either kind of window,
// get byte-identical answers and draw the same panel; a source that derives the next reset from
// the first request is caught.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { implement } from "iii-effect";
import { test } from "vitest";
import { status } from "watch/contracts";
import type { StatusView } from "watch/report";

import { healthModel } from "../ui/src/team/health-words.ts";
import { answers, answersFrom, neighbourLeaks } from "./differencing/drill.ts";
import type { Asked, Refused, Seen, Source } from "./differencing/drill.ts";
import {
  firstUseWindows,
  levelAt,
  statusAt,
  windowAt,
} from "./differencing/fixture.ts";
import {
  basePool,
  drawsOn,
  HOUR,
  T,
  withDraw,
  withFirstRequest,
} from "./differencing/pool.ts";
import type { Pool } from "./differencing/pool.ts";

const UTC = { locale: "en-GB", timeZone: "UTC" };
const MINUTE = 60_000;

// The codex window open at t opened at 08:15: there m2 alone makes the first request, at two
// different minutes of that quarter.
const OPENS = T - 3 * HOUR - 45 * MINUTE;
const opening = withDraw(
  withDraw(basePool(), "m1", "codex", OPENS, 0),
  "m2",
  "codex",
  OPENS,
  10
);
const FIRST_USE: readonly [Pool, Pool] = [
  withFirstRequest(opening, "m2", "codex", OPENS + 2 * MINUTE),
  withFirstRequest(opening, "m2", "codex", OPENS + 11 * MINUTE),
];

// The claude calendar day of t opened at midnight: there m4 alone makes the first request, at two
// different minutes of that quarter.
const MIDNIGHT = T - 12 * HOUR;
let quiet = basePool();
for (const member of ["m5", "m6", "m7", "m8", "m9", "m10", "m11"]) {
  quiet = withDraw(quiet, member, "claude", MIDNIGHT, 0);
}
quiet = withDraw(quiet, "m4", "claude", MIDNIGHT, 50);
const CALENDAR: readonly [Pool, Pool] = [
  withFirstRequest(quiet, "m4", "claude", MIDNIGHT + MINUTE),
  withFirstRequest(quiet, "m4", "claude", MIDNIGHT + 13 * MINUTE),
];

const models = (seen: Seen) => seen.map(({ view }) => healthModel(view, UTC));

for (const [name, pools] of [
  ["a window that starts on first use", FIRST_USE],
  ["a calendar window", CALENDAR],
] as const) {
  test(`one member's first request time does not show: ${name}`, async () => {
    const [a, b] = await Promise.all(
      pools.map(async (pool) => await answers(pool))
    );
    assert.ok(a && b);
    assert.deepEqual(
      a.map((entry) => entry.sent),
      b.map((entry) => entry.sent)
    );
    assert.deepEqual(models(a), models(b));
    assert.deepEqual(neighbourLeaks(pools, [a, b]), []);
  });
}

test("the two first-use histories really differ in when their window opened, and the rules give both the same level", () => {
  const opened = FIRST_USE.map((pool) => windowAt(pool, "codex", T)?.start);
  assert.deepEqual(opened, [OPENS + 2 * MINUTE, OPENS + 11 * MINUTE]);
  for (const now of [T, T + HOUR]) {
    assert.equal(
      levelAt(FIRST_USE[0], "codex", now),
      levelAt(FIRST_USE[1], "codex", now)
    );
  }
  const firstDraw = (pool: Pool) =>
    drawsOn(pool, "claude").find((draw) => draw.at >= MIDNIGHT)?.at;
  assert.deepEqual(CALENDAR.map(firstDraw), [
    MIDNIGHT + MINUTE,
    MIDNIGHT + 13 * MINUTE,
  ]);
});

test("neither a first-use window nor an undeclared calendar publishes a reset", () => {
  const view = statusAt(basePool(), T);
  const reset = Object.fromEntries(
    view.providers.map((provider) => [provider.provider, provider.nextResetAt])
  );
  assert.equal(windowAt(basePool(), "claude", T)?.end, MIDNIGHT + 24 * HOUR);
  assert.deepEqual(reset, { claude: null, codex: null });
  assert.ok(firstUseWindows(basePool(), "codex").length > 1);
});

/** The v1 stand-in, except that it derives the next reset from the first request of the window. */
const fromFirstRequest =
  (pool: Pool): Source<Asked, StatusView, Refused> =>
  (clock) =>
    implement(status, () =>
      Effect.sync(() => {
        const view = statusAt(pool, clock.now);
        return {
          ...view,
          providers: view.providers.map((provider) => {
            const window = windowAt(pool, provider.provider, clock.now);
            const first = drawsOn(pool, provider.provider).find(
              (draw) => window !== null && draw.at >= window.start
            );
            return {
              ...provider,
              nextResetAt: first === undefined ? null : first.at + 5 * HOUR,
            };
          }),
        };
      })
    );

for (const [name, pools] of [
  ["a window that starts on first use", FIRST_USE],
  ["a calendar window", CALENDAR],
] as const) {
  test(`caught: a next reset derived from the first request, on ${name}`, async () => {
    const [a, b] = await Promise.all(
      pools.map(async (pool) => await answersFrom(fromFirstRequest(pool)))
    );
    assert.ok(a && b);
    assert.ok(
      neighbourLeaks(pools, [a, b]).length > 0,
      "a first request time passed"
    );
  });
}
