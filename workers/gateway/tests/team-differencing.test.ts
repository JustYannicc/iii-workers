// Differencing drill for what the team Health panel reads. Every watch::status call of the drill's
// call list goes through gateway::team::health, as the page makes it, against a synthetic pool.
// In v1 watch::status publishes no exact capacity figure, so no pool-wide sum reaches the page and
// the subtraction audit has nothing to combine: what is checked here is that those fields are null
// at every call and clock. The gated readings a source would otherwise publish stay only as
// controls on the audit itself. Neighbour tests for presence and thresholds are in
// team-neighbours.test.ts. Calls of functions the gateway does not pass on yet are pending, by name.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { test } from "vitest";

import { projection } from "../../watch/src/page-quarters.ts";
import { audit } from "./differencing/audit.ts";
import type { Figure } from "./differencing/audit.ts";
import { answers, calls, callsFile } from "./differencing/drill.ts";
import type { Seen } from "./differencing/drill.ts";
import { levelsLeak } from "./differencing/levels.ts";
import {
  ALONE,
  basePool,
  idle,
  scaled,
  withDraw,
} from "./differencing/pool.ts";
import type { Pool } from "./differencing/pool.ts";
import {
  certifiedQuarterFigures,
  owners,
  readingAt,
  readingFigure,
} from "./differencing/readings.ts";
import type { Gate } from "./differencing/readings.ts";
import { rulesLeak, watchPublishes } from "./differencing/rules-leak.ts";
import type { Publish } from "./differencing/rules-leak.ts";

const here = (file: string) => new URL(file, import.meta.url);
const sha256 = (bytes: Buffer | string) =>
  createHash("sha256").update(bytes).digest("hex");

test("the drill's inputs are the pinned ones", () => {
  // The call list as written here, and as first written (one-space JSON).
  assert.equal(
    sha256(callsFile),
    "4ef8d4fd6f688e2165481e3a6c7ea12f88dd04d951b0db071921b31e58a22682"
  );
  assert.equal(
    sha256(`${JSON.stringify(JSON.parse(callsFile), null, 1)}\n`),
    "1f8af5630674435e25bf87f8ec5c941d640c0e7992cd444b0c0922f91654152c"
  );
  assert.equal(
    sha256(readFileSync(here("differencing/audit.ts"))),
    "e31eb6f9f0aa44ea7ece23874bdb3d2a78036820c03b184e94a750ce67dbed98"
  );
  assert.equal(
    sha256(readFileSync(here("differencing/levels.ts"))),
    "27e9549a1f36181e29f8daf1b3c31134535e68040a39fd857167ca2fc93a3526"
  );
  assert.equal(calls.length, 200);
});

/** The exact readings `seen` publishes, as sums of the ground truth's draws. */
const publishedFigures = (pool: Pool, seen: Seen): Figure[] =>
  seen.flatMap(({ now, view }) =>
    view.providers.flatMap((provider) =>
      provider.exactAt === null
        ? []
        : [readingFigure(pool, provider.provider, now, provider.exactAt)]
    )
  );

/** The readings `gate` would publish at the clocks of `seen`, were exact readings published. */
const gatedFigures = (pool: Pool, seen: Seen, gate: Gate): Figure[] =>
  seen.flatMap(({ now, view }) =>
    view.providers.flatMap((provider) => {
      const at = readingAt(pool, provider.provider, now, gate);
      return at === null
        ? []
        : [readingFigure(pool, provider.provider, now, at)];
    })
  );

const recovered = (pool: Pool, figures: readonly Figure[]) =>
  audit({ figures, members: owners(pool) }).map((found) =>
    found.members.join("+")
  );

test("every watch::status call of the list is answered, at every clock it names", async () => {
  const seen = await answers(basePool());
  assert.equal(seen.length, 8);
  // No 15-minute boundary between t, t+5m and t:07: the same bytes.
  const at = (clock: string) =>
    seen.find((entry) => entry.clock === clock)?.sent;
  assert.equal(at("t+5m"), at("t"));
  assert.equal(at("t:07"), at("t"));
  assert.notEqual(at("t+15m"), at("t"));
  for (const { now, view } of seen) {
    assert.equal(view.asOf, Math.floor(now / 900_000) * 900_000);
  }
});

test("no exact capacity figure reaches the page at any call or clock, whatever the pool did", async () => {
  const base = basePool();
  const pools = [
    base,
    scaled(base, "m9", "claude", 50),
    idle(base, "m1", "codex"),
    withDraw(base, "m1", "claude", ALONE, 0),
  ];
  const runs = await Promise.all(
    pools.map(async (pool) => await answers(pool))
  );
  for (const { clock, view } of runs.flat()) {
    for (const provider of view.providers) {
      assert.deepEqual(
        [
          provider.deficit,
          provider.exhaustionAt,
          provider.exactAt,
          provider.unit,
        ],
        [null, null, null, null],
        `${clock} ${provider.provider}`
      );
    }
  }
});

test("cases 25r and 28: with no exact reading published, there is nothing to combine, even beside every certified quarter's total", async () => {
  const pool = basePool();
  const seen = await answers(pool);
  const published = publishedFigures(pool, seen);
  assert.deepEqual(published, []);
  assert.deepEqual(
    recovered(pool, [...published, ...certifiedQuarterFigures(pool)]),
    []
  );
});

test("controls on the audit: readings gated on three members since the last one would leak, gated on every quarter would not", async () => {
  // Not about the answers: readings v1 never publishes, built from the ground truth, to show the
  // audit bites on this pool. Gated only on three members since the previous reading, a reading
  // brackets the quarter where m1 drew alone, and the certified quarter totals beside it isolate
  // m1. Gated on every quarter since the reset being certified, nothing is recoverable.
  const pool = basePool();
  const seen = await answers(pool);
  const certified = certifiedQuarterFigures(pool);
  assert.deepEqual(
    recovered(pool, [...gatedFigures(pool, seen, "distinct"), ...certified]),
    ["m1"]
  );
  assert.deepEqual(
    recovered(pool, [
      ...gatedFigures(pool, seen, "every-quarter"),
      ...certified,
    ]),
    []
  );
});

test("case 29: what the availability level alone tells about one active member, measured", () => {
  const measured = levelsLeak();
  // Printed, as the residual the level is accepted with.
  process.stdout.write(
    [
      `case 29: ${measured.levels} levels, ${measured.runs} simulated windows of 300 min, read every minute, one member active`,
      `  level changes per window: mean ${measured.meanChanges.toFixed(2)}, max ${measured.maxChanges}`,
      `  bracket on the member's cumulative draw (share of the pool limit): median ${measured.bracket.median.toFixed(2)}, p10 ${measured.bracket.p10.toFixed(2)}, p90 ${measured.bracket.p90.toFixed(2)}`,
      `  timing: at most ${measured.bitsPerChange.toFixed(1)} bits per change, ${measured.bitsPerWindow.toFixed(1)} bits per window`,
      `  compare: exact 15-minute readings give ${measured.exactReadingsPerWindow} points of the draw per window`,
      "",
    ].join("\n")
  );
  assert.equal(measured.meanChanges.toFixed(2), "1.11");
  assert.equal(measured.maxChanges, 3);
  assert.deepEqual(
    [measured.bracket.median, measured.bracket.p10, measured.bracket.p90].map(
      (share) => share.toFixed(2)
    ),
    ["0.50", "0.30", "0.50"]
  );
  assert.equal(measured.bitsPerWindow.toFixed(1), "24.7");
});

/** The measurement's figures as pinned: changes, bracket and timing. */
const pinned = (measured: ReturnType<typeof rulesLeak>) =>
  [
    measured.meanChanges.toFixed(2),
    measured.maxChanges,
    measured.bracket.median.toFixed(2),
    measured.bracket.p10.toFixed(2),
    measured.bracket.p90.toFixed(2),
    measured.bitsPerWindow.toFixed(1),
  ].join(" ");

const PINNED_UNDER_RULES = "0.32 4 0.55 0.17 0.95 17.0";

test("case 29 again, under the Watch worker's own level rules: rate against reset, hysteresis, two agreeing closes", () => {
  const before = levelsLeak();
  const now = rulesLeak();
  process.stdout.write(
    [
      `case 29 under the Watch worker's level rules: ${now.runs} simulated windows of 300 min, read every minute, one member active`,
      `  level changes per window: mean ${now.meanChanges.toFixed(2)}, max ${now.maxChanges} (thresholds on what is left: mean ${before.meanChanges.toFixed(2)}, max ${before.maxChanges})`,
      `  bracket on the member's cumulative draw: median ${now.bracket.median.toFixed(2)}, p10 ${now.bracket.p10.toFixed(2)}, p90 ${now.bracket.p90.toFixed(2)} (before: median ${before.bracket.median.toFixed(2)}, p10 ${before.bracket.p10.toFixed(2)}, p90 ${before.bracket.p90.toFixed(2)})`,
      `  timing: at most ${now.bitsPerChange.toFixed(1)} bits per change, ${now.bitsPerWindow.toFixed(1)} bits per window (before: ${before.bitsPerChange.toFixed(1)} and ${before.bitsPerWindow.toFixed(1)})`,
      "",
    ].join("\n")
  );
  // A tripwire, not a number to keep current: re-pinning after a change to Watch's level rules is
  // a privacy change and needs review, since these measure what the level tells about one person.
  assert.equal(
    pinned(now),
    PINNED_UNDER_RULES,
    "the level now tells a different amount about one active member: re-pinning this is a privacy change to review"
  );
});

// What the measurement catches that the neighbour checks cannot (they read the level from the same
// rules): faults planted in the level, around Watch's view builder rather than in its code.
const noConfirmation: Publish = (reading) => {
  const latest = reading.history.at(-1);
  return (
    projection(
      "p",
      latest,
      reading.now,
      false,
      new Map<string, number | null>()
    ) ?? "unknown"
  );
};
const residue: Publish = (reading) => {
  const remaining = reading.history.at(-1)?.routes[0]?.windows[0]?.remaining;
  return remaining !== undefined && remaining % 7 === 3
    ? "tight"
    : watchPublishes(reading);
};

for (const [name, fault] of [
  ["a level published without two agreeing closes", noConfirmation],
  ["a level that turns tight on a residue of what is left", residue],
] as const) {
  test(`caught by the level measurement, not the neighbour checks: ${name}`, () => {
    assert.notEqual(pinned(rulesLeak(2000, fault)), PINNED_UNDER_RULES);
  });
}

// The replay cutoff, the second residual accepted under v1: each read replays at most the latest
// 192 quarter closes (48 hours) and starts at unknown. If a provider's candidate alternates for
// longer than that without two consecutive closes agreeing, the last confirming pair falls out of
// the replay and the newest close alone can decide the level, or leave it unknown, so a single
// threshold crossing can show at one close without the usual two-close confirmation.
//
// Case 36, the residual accepted under v1: live levels beside a true day total can pin the draw of
// a window where one member worked alone. Two reset windows that each start full and each hit the
// same threshold, with a day total equal to twice that threshold, admit exactly one split of the
// total between them. No exact figure is involved, so the linear audit cannot see it; it is a
// threshold disclosure, accepted as case 29 is.
test.todo(
  "pending case 36: levels beside a true day total, measured once the day total is passed on (accepted residual under v1)"
);

const pendingCalls = (fn: string) =>
  calls.filter((call) => call.fn === fn).length;

// Not passed on by the gateway yet: each runs here once the gateway serves it.
test.todo(
  `pending ledger::usage::report: cases 1-9, 13-16, 28b and 28c, ${pendingCalls("ledger::usage::report")} calls`
);
test.todo(
  `pending tools::report: case 10 and 10b, ${pendingCalls("tools::report")} calls`
);
// The gateway passes the forecast on, to administrators only: since 21 December everyone who can
// reach iii is one, and members reach only the model endpoint. Cases 11r and 26 were written for a
// forecast members read; whether the usage-derived figures are published at all is still open.
test.todo(
  `pending watch::forecast (administrators only): cases 11r and 26 wait on whether its usage-derived figures are published, ${pendingCalls("watch::forecast")} calls`
);
test.todo(
  "pending publication model: cases 31-35, and the closed, fixed and two-day counts of cases 30 and 37, which need the day-total and tool-week publishers"
);
