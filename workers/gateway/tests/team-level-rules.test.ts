// The level rules the panel relies on, run as the Watch worker has them (its projection and view
// builder, read from its source): a window's candidate from how long what is left lasts against the
// time to its reset, with hysteresis while the provider is tight or exhausted; an account's worst
// window; a provider's best account, ranked ok > tight > unknown > exhausted, an account with no
// usable evidence keeping it off exhausted; a change only when two consecutive quarter closes
// agree, and unknown at once only when all usable evidence is gone.
import assert from "node:assert/strict";

import { test } from "vitest";

import { projection } from "../../watch/src/page-quarters.ts";
import { pageStatus } from "../../watch/src/page-status.ts";
import type { PageReading } from "../../watch/src/page-status.ts";
import type {
  Reading,
  RouteReading,
  WindowReading,
} from "../../watch/src/readings.ts";

const MINUTE = 60_000;
const QUARTER = 15 * MINUTE;
const HOUR = 60 * MINUTE;
// A quarter close, five hours into a ten-hour window: R is five hours.
const END = Date.UTC(2026, 11, 14, 12, 0);
const OPENED = END - 5 * HOUR;
const PERIOD = 10 * HOUR;
const LIMIT = 1000;

// With five hours elapsed and five to go, T = remaining × 5 h / (1000 − remaining).
// T = 7.5 h
const OK = 600;
// T ≈ 5.6 h: over R, under 1.25 R
const BAND = 530;
// T ≈ 3.3 h
const TIGHT = 400;
// T ≈ 18 s
const ALMOST = 1;

const window = (remaining: number, at = END): WindowReading => ({
  bucket: `window-${remaining}`,
  cadence: "fixed",
  kind: "quota",
  limit: LIMIT,
  observedAt: at,
  periodMs: PERIOD,
  remaining,
  reserved: 0,
  resetAt: OPENED + PERIOD,
  shared: false,
  unit: "tokens",
});

const route = (
  account: string,
  windows: readonly WindowReading[],
  at = END,
  connected = true
): RouteReading => ({
  account,
  billing: "quota",
  connected,
  healthy: true,
  maxStreams: 4,
  model: "model-a",
  observedAt: at,
  provider: "p",
  streams: 0,
  windows,
});

const candidate = (routes: readonly RouteReading[], adverse = false) =>
  projection(
    "p",
    { at: END, regular: true, routes },
    END,
    adverse,
    new Map<string, number | null>()
  );

test("a window: exhausted when nothing is left or it runs out within a minute before its reset; tight within 48 hours", () => {
  assert.equal(candidate([route("a", [window(0)])]), "exhausted");
  assert.equal(candidate([route("a", [window(ALMOST)])]), "exhausted");
  assert.equal(candidate([route("a", [window(TIGHT)])]), "tight");
  assert.equal(candidate([route("a", [window(OK)])]), "ok");
});

test("leaving tight needs T over 1.25 times the time to the reset, or over 60 hours", () => {
  // In the band: ok from ok, but held tight while the provider is tight or exhausted.
  assert.equal(candidate([route("a", [window(BAND)])]), "ok");
  assert.equal(candidate([route("a", [window(BAND)])], true), "tight");
  // Over 1.25 R: it leaves.
  assert.equal(candidate([route("a", [window(OK)])], true), "ok");
});

test("an account is its worst window, a provider its best account, and an account with no usable evidence keeps it off exhausted", () => {
  assert.equal(candidate([route("a", [window(OK), window(TIGHT)])]), "tight");
  const cases: [readonly RouteReading[], string][] = [
    [[route("a", [window(OK)]), route("b", [window(0)])], "ok"],
    [[route("a", [window(TIGHT)]), route("b", [window(0)])], "tight"],
    [
      [route("a", [window(0)]), route("b", [window(OK)], END, false)],
      "unknown",
    ],
    [[route("a", [window(0)]), route("b", [window(0)])], "exhausted"],
  ];
  for (const [routes, expected] of cases) {
    assert.equal(candidate(routes), expected);
  }
  // No usable evidence at all: no candidate, which publishes unknown at once.
  assert.equal(candidate([route("a", [window(OK)], END, false)]), undefined);
});

/** How a level is published from what Watch reads: its own view builder, unless a test plants a fault. */
type Publish = (reading: PageReading) => string | undefined;

const watchLevel: Publish = (reading) =>
  pageStatus(reading).providers[0]?.level;

/** The level published after a run of closes, each with one account's balance, or lost (null). */
const after = (
  balances: readonly (number | null)[],
  publish: Publish = watchLevel
) => {
  const opened = END - 6 * HOUR;
  const history: Reading[] = balances.map((remaining, index) => {
    const at = END - (balances.length - 1 - index) * QUARTER;
    const windows = [
      {
        ...window(remaining ?? OK, at),
        periodMs: 20 * HOUR,
        resetAt: opened + 20 * HOUR,
      },
    ];
    return {
      at,
      regular: true,
      routes: [route("a", windows, at, remaining !== null)],
    };
  });
  return publish({ history, incidents: [], now: END });
};

// Over this window, 999 left is ok and 100 left is tight at every close used here.
const FULL = 999;
const SHORT = 100;

/** Where `publish` breaks the two-close rule: each case it gets wrong. */
const twoCloseBreaks = (publish: Publish) =>
  (
    [
      [[FULL, FULL, SHORT, FULL, FULL], "ok"],
      [[FULL, FULL, SHORT, SHORT], "tight"],
      [[FULL, FULL, SHORT], "ok"],
      // Each replay starts at unknown: one close confirms nothing.
      [[FULL], "unknown"],
    ] as const
  ).flatMap(([balances, expected]) => {
    const got = after(balances, publish);
    return got === expected
      ? []
      : [`${balances.join(",")}: ${got} not ${expected}`];
  });

test("a change needs two consecutive closes that agree: a single quarter that would change the level changes nothing", () => {
  assert.deepEqual(twoCloseBreaks(watchLevel), []);
});

// A planted fault: the candidate at the latest close, published without confirmation.
const latestAlone: Publish = (reading) =>
  projection(
    "p",
    reading.history.at(-1),
    reading.now,
    false,
    new Map<string, number | null>()
  ) ?? "unknown";

test("caught by these rules: a level published from the latest close alone, without two agreeing closes", () => {
  assert.notDeepEqual(twoCloseBreaks(latestAlone), []);
});

test("losing all usable evidence publishes unknown at once", () => {
  assert.equal(after([FULL, FULL, FULL, null]), "unknown");
});

// The replay cutoff, the second accepted residual of v1, measured as a tripwire: a level confirmed
// ok, then a candidate alternating tight and ok at every close. Each read replays only the latest
// 192 closes and starts at unknown, so once the last agreeing pair leaves the replay the level
// turns unknown at once, at one close, without two closes agreeing on anything. Re-pinning this
// after a change to Watch's rules is a privacy change to review.
test("the replay cutoff, measured: an alternating candidate turns a confirmed level unknown at its 191st close", () => {
  const first = END - 60 * HOUR;
  const opened = first - 24 * HOUR;
  const steady = 8;
  const history: Reading[] = [];
  const levels: (string | undefined)[] = [];
  for (let close = 0; close < steady + 200; close += 1) {
    const at = first + close * QUARTER;
    const alternating = close >= steady && (close - steady) % 2 === 0;
    const windows = [
      {
        ...window(alternating ? SHORT : FULL, at),
        periodMs: 240 * HOUR,
        resetAt: opened + 240 * HOUR,
      },
    ];
    history.push({ at, regular: true, routes: [route("a", windows, at)] });
    levels.push(watchLevel({ history, incidents: [], now: at }));
  }
  const turned = levels.findIndex(
    (level, close) => close >= steady && level !== "ok"
  );
  assert.deepEqual(
    [turned - steady, levels[turned], levels.at(-1)],
    [190, "unknown", "unknown"],
    "the replay cutoff now shows differently: re-pinning this is a privacy change to review"
  );
});
