// A window that starts on first use, followed past its expiry. Two histories that differ only in
// the quarter of one member's first request (m2 alone on codex, drawing the whole limit at 08:15 in
// one and at 08:30 in the other, nothing else on codex until both windows have expired) are called
// at every quarter from before the first request to past both expiries.
//
// Everything the page gets is the same in both but the level: the level turns exhausted, and
// recovers after expiry, one quarter later in the second. That is a measured residual of the
// level exception, pending the owner's ruling: Watch withholds the next reset of such a window to
// hide exactly when it began, and the level's recovery shows it to the quarter for a reader who
// knows which window constrained the provider. The test pins the difference, so it fails if Watch
// changes the rule. A source that also publishes the window's reset, rounded to the quarter, is
// caught by the same pair.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { implement } from "iii-effect";
import { test } from "vitest";
import { status } from "watch/contracts";
import type { StatusView } from "watch/report";

import { answers, answersFrom, neighbourLeaks } from "./differencing/drill.ts";
import type {
  Asked,
  Clock,
  Refused,
  Seen,
  Source,
} from "./differencing/drill.ts";
import { firstUseWindows, statusAt, windowAt } from "./differencing/fixture.ts";
import { basePool, HOUR, QUARTER, T, withDraw } from "./differencing/pool.ts";
import type { Pool } from "./differencing/pool.ts";

const MINUTE = 60_000;
const OPENS = T - 3 * HOUR - 45 * MINUTE;
const LIMIT = 10_000;

// Nothing on codex from 08:15 until both windows have expired (14:30).
let quiet = basePool();
for (let quarter = OPENS; quarter < OPENS + 25 * QUARTER; quarter += QUARTER) {
  for (const member of ["m1", "m2"]) {
    quiet = withDraw(quiet, member, "codex", quarter, 0);
  }
}
const PAIR: readonly [Pool, Pool] = [
  withDraw(quiet, "m2", "codex", OPENS, LIMIT),
  withDraw(quiet, "m2", "codex", OPENS + QUARTER, LIMIT),
];

// Every quarter from 08:00 to 14:45, and a minute after a few of them.
const CLOCKS: readonly Clock[] = Array.from({ length: 28 }, (_, index) => {
  const now = OPENS - QUARTER + index * QUARTER;
  return { clock: new Date(now).toISOString().slice(11, 16), now };
}).flatMap((clock) =>
  clock.now % HOUR === 0
    ? [clock, { clock: `${clock.clock}+7m`, now: clock.now + 7 * MINUTE }]
    : [clock]
);

/** The first clock at which the codex level is `level` after `from`. */
const firstAt = (seen: Seen, level: string, from: number) =>
  seen.find(
    (entry) =>
      entry.now >= from &&
      entry.view.providers.find((provider) => provider.provider === "codex")
        ?.level === level
  )?.now;

/** A clock's time of day, for the printed measurement. */
const at = (now: number | undefined) =>
  now === undefined ? "never" : new Date(now).toISOString().slice(11, 16);

const withoutLevels = ({ view }: Seen[number]) =>
  JSON.stringify({
    ...view,
    providers: view.providers.map(({ level: _level, ...rest }) => rest),
  });

test("the pair's first-use windows open a quarter apart, and both have expired by 14:15", () => {
  const opened = PAIR.map(
    (pool) =>
      firstUseWindows(pool, "codex").find((w) => w.start >= OPENS)?.start
  );
  assert.deepEqual(opened, [OPENS, OPENS + QUARTER]);
  assert.deepEqual(
    PAIR.map((pool) => windowAt(pool, "codex", OPENS + 24 * QUARTER)),
    [null, null]
  );
});

test("measured residual, pending the owner's ruling: the level shows the quarter a first-use window opened, as it turns and as it recovers", async () => {
  const [a, b] = await Promise.all(
    PAIR.map(async (pool) => await answers(pool, CLOCKS))
  );
  assert.ok(a && b);
  // Everything but the level is the same at every clock.
  assert.deepEqual(a.map(withoutLevels), b.map(withoutLevels));
  // Each side's level is exactly what Watch's rules give for its own history.
  assert.deepEqual(neighbourLeaks(PAIR, [a, b]), []);
  const turned = [
    firstAt(a, "exhausted", OPENS),
    firstAt(b, "exhausted", OPENS),
  ];
  const recovered = [
    firstAt(a, "ok", OPENS + 5 * HOUR),
    firstAt(b, "ok", OPENS + 5 * HOUR),
  ];
  process.stdout.write(
    `first-use window opened 08:15 vs 08:30: exhausted from ${turned.map(at).join(" vs ")}, recovered at ${recovered.map(at).join(" vs ")}\n`
  );
  // If Watch changes the rule, these flip: that is a privacy change to read, not a number to update.
  assert.deepEqual(turned, [OPENS + 2 * QUARTER, OPENS + 3 * QUARTER]);
  assert.deepEqual(recovered, [
    OPENS + 5 * HOUR + QUARTER,
    OPENS + 5 * HOUR + 2 * QUARTER,
  ]);
});

/** Watch's answer, except that it also publishes a first-use window's reset, rounded to the quarter. */
const roundedReset =
  (pool: Pool): Source<Asked, StatusView, Refused> =>
  (clock) =>
    implement(status, () =>
      Effect.sync(() => {
        const view = statusAt(pool, clock.now);
        return {
          ...view,
          providers: view.providers.map((provider) => {
            const window = windowAt(pool, provider.provider, clock.now);
            return provider.nextResetAt === null && window !== null
              ? {
                  ...provider,
                  nextResetAt: Math.floor(window.end / QUARTER) * QUARTER,
                }
              : provider;
          }),
        };
      })
    );

test("caught: a next reset taken from the first-use window, even rounded to the quarter", async () => {
  const [a, b] = await Promise.all(
    PAIR.map(async (pool) => await answersFrom(roundedReset(pool), CLOCKS))
  );
  assert.ok(a && b);
  assert.ok(
    neighbourLeaks(PAIR, [a, b]).length > 0,
    "a first-use reset passed"
  );
});
