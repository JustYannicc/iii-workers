// A pool that loses some minutes is planned like the same pool that lost none, or
// it keeps its bound.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { severalRequests } from "health-contract/forecast-view";
import { test } from "vitest";

import { isFilled, recapture } from "../src/capture-format.ts";
import type { LayoutCache } from "../src/capture-layout.ts";
import { RecordedMinute } from "../src/contracts.ts";
import { gaugeView } from "../src/gauge-projection.ts";
import type { Evidence } from "../src/planning.ts";
import { prepareCapacity } from "../src/prepare-capacity.ts";
import { growthBreach, projectCapacity } from "../src/projection.ts";
import type { Reading, RouteReading } from "../src/readings.ts";
import { fillShortGaps } from "../src/short-gaps.ts";
import { hadRoom, unsealedAround } from "../src/unsealed-quarters.ts";
import { weekAlone } from "../src/week-alone.ts";
import { bookedPool, capturedPool } from "./booked-pools.ts";
import type { BookedPool } from "./booked-pools.ts";
import { minute, route, sample, start } from "./claude-data.ts";
import type { Route } from "./claude-data.ts";
import { evidenceFor } from "./session-pools.ts";

const asRecorded = Schema.decodeUnknownSync(RecordedMinute);
const hour = 60 * minute;
const day = 24 * hour;
const week = 7 * day;
const quarter = 15 * minute;
const five = 5 * hour;

const base = { accounts: 4, booked: 30, busy: 0.4, real: 40, weeks: 2 };
const pools = {
  Claude: { ...base, provider: "claude", weekEnds: 11 * hour },
  "Codex with a week alone": {
    ...base,
    provider: "codex",
    weekEnds: 11 * hour,
    weekOnly: true,
  },
} as const satisfies Record<string, BookedPool>;
const names = ["Claude", "Codex with a week alone"] as const;

// Wednesday of the second week, in the middle of the working day.
const noon = start + 9 * day + 12 * hour + 1000;

interface Stop {
  readonly from: number;
  readonly minutes: number;
}
const during = ({ from, minutes }: Stop, at: number) =>
  at > from && at < from + minutes * minute;

/** The pool stands still for these minutes, and every one of them is read. */
const still = (pool: BookedPool, stop: Stop): BookedPool => ({
  ...pool,
  load: (at) => {
    if (at >= stop.from - minute && at < stop.from + stop.minutes * minute) {
      return 0;
    }
    const own = ((at - start) / hour) % 24;
    return own >= 8 && own < 18 ? pool.busy : pool.busy / 20;
  },
});

const evidenceOf = (pool: BookedPool, history = bookedPool(pool)) =>
  evidenceFor(
    history,
    8,
    pool.provider,
    history.at(-1)?.routes[0]?.account ?? ""
  );

/** The same without the readings of the stop, and without the seals it costs. */
const lose = (input: Evidence, stop: Stop, seals = true): Evidence => {
  const to = stop.from + stop.minutes * minute;
  return {
    ...input,
    counters: input.counters.filter(
      ({ bucket }) => !seals || bucket + quarter <= stop.from || bucket > to
    ),
    history: input.history.filter((row) => !during(stop, row.at)),
  };
};

const read = (input: Evidence) => {
  const { request, verify } = prepareCapacity(input, [8], false, true);
  const { stages } = projectCapacity(request, verify, "exhausted");
  const {
    providers: [dial],
  } = gaugeView(prepareCapacity(input, [], true));
  assert.ok(dial);
  return {
    dial,
    now: stages[0]?.providers[0],
    twice: stages[1]?.providers[0],
  };
};

const same = (lost: Evidence, twin: Evidence) => {
  const [own, whole] = [read(lost), read(twin)];
  assert.notEqual(whole.now?.required ?? null, null);
  assert.equal(own.now?.required, whole.now?.required);
  assert.equal(own.twice?.required, whole.twice?.required);
  assert.ok("sparePercent" in own.dial && "sparePercent" in whole.dial);
  assert.equal(own.dial.upperBound, undefined);
  assert.equal(own.dial.sparePercent, whole.dial.sparePercent);
};

const filledIn = (input: Evidence, provider = "claude") =>
  fillShortGaps(input.history, {
    counted: new Set([provider]),
    counters: input.counters,
    reserve: input.policy.reserve,
    seen: input.history,
    weeks: [
      { from: start, to: start + week },
      { from: start + week, to: start + 2 * week },
    ],
  }).rows.filter(isFilled);

/** Nothing is filled, and the page says what it said before. */
const staysBound = (input: Evidence) => {
  assert.equal(filledIn(input).length, 0);
  const { dial, now } = read(input);
  assert.equal(now?.required, null);
  assert.ok(!("sparePercent" in dial) || dial.upperBound === true);
};

for (const name of names) {
  const pool = pools[name];
  test(`${name}: a lost minute costs nothing`, () => {
    const twin = evidenceOf(pool);
    same(lose(twin, { from: noon, minutes: 2 }, false), twin);
  });
  for (const minutes of [3, 20, 30]) {
    test(`${name}: a stop of ${minutes} minutes costs nothing`, () => {
      const stop = { from: noon, minutes };
      const twin = evidenceOf(still(pool, stop));
      same(lose(twin, stop), twin);
    });
  }
}

const plain = (rows: readonly Reading[]) =>
  rows.map(({ at, routes }) => [
    at,
    routes.map((r) =>
      r.windows.map((w) => [w.remaining, w.resetAt, w.observedAt])
    ),
  ]);
const sealsFor = (many: number): Evidence["counters"] =>
  Array.from({ length: many }, (_, i) => ({
    blocked: 0,
    bucket: start + i * quarter,
    failures: 0,
    provider: "",
    requests: 0,
    throttles: 0,
  }));

test("the real capture stores the minutes around a stop as the made-up one", async () => {
  const stop = { from: start + 40 * minute + 1000, minutes: 12 };
  const pool = still(pools.Claude, stop);
  const stored = await capturedPool(pool, 70);
  assert.deepEqual(plain(stored), plain(bookedPool(pool).slice(0, 70)));
  const left = stored.filter((row) => !during(stop, row.at));
  const { rows } = fillShortGaps(left, {
    counted: new Set(["claude"]),
    counters: sealsFor(6),
    reserve: 0.2,
    seen: left,
    weeks: [{ from: start, to: start + week }],
  });
  assert.equal(rows.filter(isFilled).length, 11);
  assert.equal(rows.length, stored.length);
});

// Two accounts, an hour of them, with a gap after the thirtieth minute. The end
// of the five hours is given in minutes.
interface Two {
  readonly missing?: number;
  /** Used before the gap and after it, of five hours and of the week. */
  readonly before?: readonly [number, number];
  readonly after?: readonly [number, number];
  readonly end?: number;
  /** When the week of the account ends. */
  readonly weekEnd?: number;
  readonly change?: (r: Route, i: number) => Route;
}
const count = 80;
const two = ({
  after = [3000, 600],
  before = [3000, 600],
  change = (r) => r,
  end = 200,
  missing = 10,
  weekEnd = 9000,
}: Two) => {
  const cache: LayoutCache = new Map();
  const rows = Array.from({ length: count }, (_, i) => {
    const at = start + i * minute;
    const [spent, weekly] = i <= 30 ? before : after;
    const own = route(at, [0, 0], "a");
    // The use before the gap comes little by little.
    const part = Math.min(1, i / 25);
    const windows = own.windows.map((w, j) => {
      const ends = start + (j === 0 ? end : weekEnd) * minute;
      const over = at >= ends;
      const used = (j === 0 ? spent : weekly) * (i <= 30 ? part : 1);
      return {
        ...w,
        remaining: w.remaining - Math.round(used),
        resetAt: over ? ends + (j === 0 ? five : week) : ends,
      };
    });
    const other = route(at, [500, 100], "b");
    return sample(
      at,
      [{ ...own, windows }, other].map((r) => change(r, i)),
      cache
    );
  });
  return rows.filter((_, i) => i <= 30 || i > 30 + missing);
};
const fill = (
  rows: readonly Reading[],
  reserve = 0.2,
  counters = sealsFor(6),
  seen = rows
) =>
  fillShortGaps(rows, {
    counted: new Set(["claude"]),
    counters,
    reserve,
    seen,
    weeks: [{ from: start, to: start + week }],
  }).rows;
const leftOf = (rows: readonly Reading[], limit = 0) =>
  rows.flatMap((row) =>
    isFilled(row) ? [row.routes[0]?.windows[limit]?.remaining ?? -1] : []
  );

test("a limit that goes on keeps its last balance until the next reading", () => {
  const rows = fill(two({ after: [4500, 900] }));
  assert.deepEqual(
    leftOf(rows),
    Array.from({ length: 10 }, () => 7000)
  );
});

test("a period that ended counts what its last reading could not show", () => {
  // The week went on by 2 points, and one cost 5 of five hours. With a point of
  // rounding each: 200 * (3000 + 100) / (600 - 100).
  const rows = fill(two({ after: [500, 800], end: 35 }));
  const left = leftOf(rows);
  assert.equal(left[4], 7000 - 1240);
  assert.deepEqual(left.slice(0, 4), [7000, 7000, 7000, 7000]);
  assert.ok(left.slice(5).every((own) => own === 10_000));
  const instant = rows.filter(isFilled).at(4);
  assert.equal(instant?.at, start + 35 * minute - 1);
});

test("a period that ended never counts more than it had left", () => {
  const rows = fill(
    two({ after: [500, 900], before: [9500, 600], end: 35 }),
    0
  );
  assert.equal(leftOf(rows)[4], 0);
});

test("a period that ended counts nothing if the week stood still", () => {
  const left = leftOf(
    fill(two({ after: [0, 100], before: [200, 100], end: 35 }))
  );
  assert.equal(left.length, 10);
  assert.equal(left[3], 9800);
  assert.equal(left[4], 10_000);
});

test("the five hours tell what a week that ended still took", () => {
  // 10 points of five hours, where 29 of them cost 6 of the week and one more.
  const rows = fill(two({ after: [4000, 0], weekEnd: 35 }));
  const own = rows.find((row) => row.at === start + 35 * minute - 1);
  assert.equal(
    own?.routes[0]?.windows[1]?.remaining,
    10_000 - 600 - Math.ceil((1000 * 700) / 2900)
  );
});

const unproven = {
  "a balance that rose without its date": { after: [2900, 600] },
  "a fall of more than the reserve leaves": {
    after: [9500, 1900],
    before: [1000, 200],
  },
  "a gap of more than half an hour": { missing: 30 },
  "a week that says too little about five hours": {
    after: [100, 200],
    before: [900, 100],
    end: 35,
  },
  "an account that is gone": {
    change: (r, i) =>
      i > 30 && r.account === "b" ? { ...r, account: "c" } : r,
  },
  "an account that is not back": {
    change: (r, i) =>
      i > 30 && r.account === "b"
        ? { ...r, healthy: false, unavailable: true, windows: [] }
        : r,
  },
  "an account that is signed out after it": {
    change: (r, i) =>
      i > 30 && r.account === "b"
        ? { ...r, connected: false, healthy: false, windows: [] }
        : r,
  },
  "another date": {
    change: (r, i) =>
      i > 30 && r.account === "a"
        ? {
            ...r,
            windows: r.windows.map((w) => ({
              ...w,
              resetAt: (w.resetAt ?? 0) + 10 * minute,
            })),
          }
        : r,
  },
  "both limits that ended": { after: [500, 100], end: 35, weekEnd: 36 },
  "five hours that ended without a week beside them": {
    after: [500, 0],
    change: (r) => ({ ...r, windows: r.windows.slice(0, 1) }),
    end: 35,
  },
} satisfies Record<string, Two>;
for (const [what, own] of Object.entries<Two>(unproven)) {
  test(`${what}: the gap stays`, () => {
    const rows = two(own);
    assert.equal(fill(rows), rows);
  });
}

test("the first minutes after a stop that lack an account belong to it", () => {
  const rows = two({
    after: [3500, 700],
    change: (r, i) =>
      i > 40 && i < 44 && r.account === "b"
        ? { ...r, healthy: false, unavailable: true, windows: [] }
        : r,
  });
  const own = fill(rows);
  assert.equal(own.filter(isFilled).length, 13);
  assert.equal(own.length, count);
});

test("a gap at the end of a week keeps the bound", () => {
  const stop = { from: start + week - 5 * minute + 1000, minutes: 10 };
  staysBound(lose(evidenceOf(still(pools.Claude, stop)), stop));
});

test("gaps of more than half an hour within five hours keep the bound", () => {
  const first = { from: noon, minutes: 18 };
  const second = { from: noon + 3 * hour, minutes: 18 };
  const twin = evidenceOf(still(still(pools.Claude, first), second));
  staysBound(lose(lose(twin, first), second));
  const later = { from: noon + 6 * hour, minutes: 18 };
  const apart = lose(
    lose(evidenceOf(pools.Claude), first, false),
    later,
    false
  );
  assert.ok(filledIn(apart).length > 0);
});

test("a failed capture is a lost minute", () => {
  const twin = evidenceOf(pools.Claude);
  const failed = {
    ...twin,
    history: twin.history.map((row) =>
      row.at === noon ? { at: row.at, routes: [], unavailable: true } : row
    ),
  };
  same(failed, twin);
});

test("without its seal a quarter beside no gap stays missing", () => {
  const twin = evidenceOf(pools.Claude);
  const bucket = Math.floor(noon / quarter) * quarter;
  staysBound({
    ...twin,
    counters: twin.counters.filter((row) => row.bucket !== bucket),
  });
});

test("a quarter without its seal beside a lost minute counts by the same evidence", () => {
  const twin = evidenceOf(pools.Claude);
  same(lose(twin, { from: noon, minutes: 2 }), twin);
});

const at = (i: number) => start + i * quarter;
test("only the quarters in a row with the gap count, and four at most", () => {
  const sealed = new Set([0, 1, 3, 6, 8, 9, 10, 11].map(at));
  assert.deepEqual(
    unsealedAround(sealed, at(4) + minute, at(5) + minute).toSorted(
      (a, b) => a - b
    ),
    [4, 5].map(at)
  );
  // The gap's own quarter has its seal, so the one before says nothing.
  assert.deepEqual(unsealedAround(sealed, at(3), at(3) + 5 * minute), []);
  assert.ok(unsealedAround(new Set(), at(20), at(21)).length > 4);
  assert.equal(hadRoom("claude", [0, 1, 2, 3, 4].map(at), []), false);
});

const room = {
  "are full of requests": (r) => ({ ...r, streams: r.maxStreams }),
  "have less than a tenth of a limit": (r) => ({
    ...r,
    windows: r.windows.map((w, i) => (i === 0 ? { ...w, remaining: 999 } : w)),
  }),
  "take no new request": (r) => ({ ...r, waits: true }),
  "were not read": (r) => ({ ...r, unavailable: true, windows: [] }),
} satisfies Record<string, (r: RouteReading) => RouteReading>;
for (const [what, change] of Object.entries(room)) {
  test(`all accounts but one ${what}: somebody can have been refused`, () => {
    const now = start + 5 * minute;
    const routes = ["a", "b", "c"].map((name) => route(now, [100, 100], name));
    const ask = (few: number) =>
      hadRoom(
        "claude",
        [start],
        [{ at: now, routes: routes.map((r, i) => (i < few ? change(r) : r)) }]
      );
    assert.equal(ask(1), true);
    assert.equal(ask(2), false);
  });
}

const minuteWith = (i: number, empty: readonly string[]) => ({
  at: start + i * minute,
  routes: ["a", "b", "c", "d"].map((name) =>
    route(start + i * minute, [empty.includes(name) ? 10_000 : 100, 100], name)
  ),
});
const askMinutes = (...rows: readonly (readonly string[])[]) =>
  hadRoom(
    "claude",
    [start],
    rows.map((empty, i) => minuteWith(i, empty))
  );
test("two accounts that ran empty at once can have refused somebody", () => {
  assert.equal(askMinutes([], ["a"], ["a", "b"]), true);
  assert.equal(askMinutes([], ["a", "b"]), false);
});

// One of them is empty after it, then two. The other two have room all along.
const across = (empty: readonly string[]) =>
  [0, 1, 21, 22].map((i) => minuteWith(i, i > 1 ? empty : []));
test("two accounts that ran empty exactly across the gap keep the bound", () => {
  const quarters = [start, start + quarter];
  assert.equal(hadRoom("claude", quarters, across(["a"])), true);
  assert.equal(hadRoom("claude", quarters, across(["a", "b"])), false);
});

const minuteAt = (when: number, used: number) => ({
  at: when,
  routes: ["a", "b"].map((name) => route(when, [used, 100], name)),
});
const askBeside = (before: number, after: number) =>
  hadRoom(
    "claude",
    [at(1)],
    [
      minuteAt(at(1) - minute, before),
      minuteAt(at(1) + minute, 100),
      minuteAt(at(2) + minute, after),
    ]
  );
test("the readings beside the quarters count too", () => {
  assert.equal(askBeside(100, 100), true);
  assert.equal(askBeside(9500, 100), false);
  assert.equal(askBeside(100, 9500), false);
});

test("a stop after which nobody can say whether there was room keeps the bound", () => {
  const stop = { from: noon, minutes: 10 };
  const twin = evidenceOf(still(pools.Claude, stop));
  const cache: LayoutCache = new Map();
  const slots = [...new Set(twin.history[0]?.routes.map((r) => r.account))];
  const refused = {
    ...twin,
    history: twin.history.map((row) =>
      row.at > noon - 3 * minute && row.at <= noon
        ? recapture(
            row,
            row.routes.map((r) =>
              slots.indexOf(r.account) > 0 ? { ...r, healthy: false } : r
            ),
            cache
          )
        : row
    ),
  };
  staysBound(lose(refused, stop));
});

test("another provider keeps its gap, and its figures stay the same", () => {
  const stop = { from: noon, minutes: 10 };
  const claude = bookedPool(still(pools.Claude, stop));
  const codex = bookedPool(still(pools["Codex with a week alone"], stop));
  const cache: LayoutCache = new Map();
  // Two of the three Codex accounts are gone after the gap.
  const mixed = claude.map((row, i) => {
    const { routes } = asRecorded({
      at: row.at,
      routes: [
        ...row.routes,
        ...(codex[i]?.routes ?? []).filter(
          (_, a) => a < (row.at > noon ? 2 : 4)
        ),
      ],
    });
    return sample(row.at, routes, cache);
  });
  const ask = (history: readonly Reading[]) => {
    const input = lose(evidenceOf(pools.Claude, history), stop);
    const own = {
      ...input,
      policy: {
        ...input.policy,
        prices: [
          ...input.policy.prices,
          ...evidenceOf(pools["Codex with a week alone"], codex).policy.prices,
        ],
      },
    };
    const { request, verify } = prepareCapacity(own, [], false, true);
    return new Map(
      projectCapacity(request, verify, "exhausted").stages[0]?.providers.map(
        (row) => [row.provider, row]
      )
    );
  };
  const [both, alone] = [ask(mixed), ask(claude)];
  assert.notEqual(alone.get("claude")?.required ?? null, null);
  assert.equal(both.get("claude")?.required, alone.get("claude")?.required);
  assert.equal(both.get("codex")?.required, null);
});

test("a filled minute confirms no booking for what the week alone needs", () => {
  const rows = bookedPool({
    ...pools["Codex with a week alone"],
    accounts: 2,
    booked: 900,
  });
  const from = rows.findIndex((row) => row.at >= noon);
  const lost = rows.filter((_, i) => i <= from || i > from + 5);
  const input = evidenceOf(pools["Codex with a week alone"], lost);
  const { rows: own } = fillShortGaps(lost, {
    counted: new Set(["codex"]),
    counters: input.counters,
    reserve: 0.2,
    seen: lost,
    weeks: [
      { from: start, to: start + week },
      { from: start + week, to: start + 2 * week },
    ],
  });
  assert.ok(own.some(isFilled));
  const spans = [{ from: start + week, to: start + 2 * week }];
  const [least = 0] = weekAlone(own, spans);
  const [all = 0] = weekAlone(rows, spans);
  assert.ok(least > 0);
  assert.ok(least <= all);
});

const warns = (input: Evidence) => {
  const { request, verify } = prepareCapacity(input, [], false);
  return growthBreach(request, "claude", verify)?.breach === true;
};
test("a stop sends no warning that the pool without it would not send", () => {
  const stop = { from: noon, minutes: 20 };
  const told = [0.2, 0.5, 0.8].map((busy) => {
    const twin = evidenceOf(still({ ...pools.Claude, busy }, stop));
    return [warns(lose(twin, stop)), warns(twin)];
  });
  assert.ok(told.every(([own, whole]) => own === false || whole === true));
  assert.ok(told.some(([, whole]) => whole === true));
  assert.ok(told.some(([, whole]) => whole === false));
});

test("what is still a bound says why", () => {
  const stop = { from: noon, minutes: 40 };
  const { now } = read(lose(evidenceOf(still(pools.Claude, stop)), stop));
  // Two weeks were read, and one of them has the gap.
  assert.equal(
    now?.reason,
    "Fewer than two complete comparable periods are available"
  );
  assert.equal(now.required, null);
});

test("a five-hour limit that ends in a stop costs nothing", () => {
  const twin = evidenceOf(pools.Claude);
  const end = twin.history
    .find((row) => row.at >= noon)
    ?.routes.flatMap((r) => r.windows)
    .find((w) => w.periodMs === five && w.resetAt !== null)?.resetAt;
  const stop = { from: (end ?? 0) - 6 * minute, minutes: 12 };
  const whole = evidenceOf(still(pools.Claude, stop));
  const lost = lose(whole, stop);
  assert.ok(filledIn(lost).length > 0);
  same(lost, whole);
});

test("ChatGPT with five hours keeps its dial and its least number", () => {
  const stop = { from: noon, minutes: 20 };
  const pool = still(
    { ...base, joined: true, provider: "codex", weekEnds: 11 * hour },
    stop
  );
  const twin = evidenceOf(pool);
  const [own, whole] = [read(lose(twin, stop)), read(twin)];
  assert.ok("sparePercent" in own.dial && "sparePercent" in whole.dial);
  assert.equal(own.dial.sparePercent, whole.dial.sparePercent);
  assert.equal(own.dial.upperBound, whole.dial.upperBound);
  assert.equal(own.now?.minimumAccounts, whole.now?.minimumAccounts);
  assert.equal(own.now?.reason, whole.now?.reason);
});

test("a fall of more than the reserve leaves never gets the reason for several requests", () => {
  const cache: LayoutCache = new Map();
  const twin = evidenceOf(pools.Claude);
  const [slot] = twin.history[0]?.routes ?? [];
  const day9 = twin.history.map((row) =>
    row.at > noon && row.at < noon + 30 * minute
      ? recapture(
          row,
          row.routes.map((r) =>
            r.account === slot?.account
              ? {
                  ...r,
                  windows: r.windows.map((w) =>
                    w.periodMs === five ? { ...w, remaining: 0 } : w
                  ),
                }
              : r
          ),
          cache
        )
      : row
  );
  const lost = lose({ ...twin, history: day9 }, { from: noon, minutes: 10 });
  assert.equal(filledIn(lost).length, 0);
  assert.notEqual(read(lost).now?.reason, severalRequests);
});

// Another family's week beside the two limits of the first account.
const withFamily =
  (after: number) =>
  (r: Route, i: number): Route => {
    const [, common] = r.windows;
    return r.account !== "a" || !common
      ? r
      : {
          ...r,
          windows: [
            ...r.windows,
            {
              ...common,
              bucket: "a-seven_day_fable",
              claudeWindow: "seven_day_fable",
              remaining: i <= 30 ? 6000 : after,
              resetAt: start + (i <= 30 ? 35 : 35 + week / minute) * minute,
            },
          ],
        };
  };
test("a family's week that ended keeps the bound, unless the account did nothing", () => {
  const used = two({ after: [3500, 700], change: withFamily(10_000) });
  assert.equal(fill(used), used);
  const idle = two({ change: withFamily(10_000) });
  assert.equal(fill(idle).filter(isFilled).length, 10);
});

test("the gateway chose by the stored balances, so the evidence does too", () => {
  const rows = two({ after: [3500, 700] });
  const counters = sealsFor(6).filter(({ bucket }) => bucket !== at(2));
  assert.ok(fill(rows, 0.2, counters).some(isFilled));
  const booked = (part: "remaining" | "reserved") =>
    two({
      after: [3500, 700],
      change: (r, i) =>
        i === 30
          ? {
              ...r,
              windows: r.windows.map((w) =>
                part === "remaining"
                  ? { ...w, remaining: 900 }
                  : { ...w, reserved: w.remaining - 900 }
              ),
            }
          : r,
    });
  for (const part of ["remaining", "reserved"] as const) {
    assert.equal(fill(rows, 0.2, counters, booked(part)), rows);
  }
});

// Both had 15 points left, and the week tells of more use than that.
const emptied = (r: Route, i: number): Route => ({
  ...r,
  account: r.account,
  windows: r.windows.map((w, j) => {
    const used = j === 0 ? [8500, 0] : [900, 1500];
    const part = Math.min(1, i / 25);
    return {
      ...w,
      remaining:
        10_000 -
        Math.round((used[i <= 30 ? 0 : 1] ?? 0) * (i <= 30 ? part : 1)),
      resetAt: start + (j === 0 ? 35 + (i <= 30 ? 0 : 300) : 9000) * minute,
    };
  }),
});
test("two accounts that ran empty and are whole again keep the bound", () => {
  const rows = two({ change: emptied });
  const missing = sealsFor(6).filter(({ bucket }) => bucket !== at(2));
  assert.equal(fill(rows, 0, missing), rows);
  assert.ok(fill(rows, 0).some(isFilled));
});

test("use from before a period says nothing about its cost", () => {
  const cache: LayoutCache = new Map();
  // One five hours end at minute 60, the next run from 80 to 380. The first gap
  // holds five points of the week that belong to the old ones.
  const rows = Array.from({ length: 420 }, (_, i) => {
    const when = start + i * minute;
    const part = Math.min(1, Math.max(0, i - 86) / 100);
    const own = route(when, [0, 0], "a");
    const spent = i > 380 ? 0 : 1000 * part;
    const old = i <= 60 ? 2000 : spent;
    const weekly = (i <= 60 ? 0 : 500) + 200 * part + (i > 380 ? 300 : 0);
    const ends = [60, 380, 680].find((end) => end >= i) ?? 680;
    return sample(
      when,
      [
        {
          ...own,
          windows: own.windows.map((w, j) => ({
            ...w,
            remaining: 10_000 - Math.round(j === 0 ? old : weekly),
            resetAt: start + (j === 0 ? ends : 9000) * minute,
          })),
        },
        route(when, [500, 100], "b"),
      ],
      cache
    );
  }).filter((_, i) => (i <= 58 || i > 85) && (i <= 370 || i > 385));
  const filled = fill(rows, 0.2, sealsFor(30));
  const last = filled.find((row) => row.at === start + 380 * minute - 1);
  // 300 * (1000 + 100) / (200 - 100)
  assert.equal(last?.routes[0]?.windows[0]?.remaining, 9000 - 3300);
});

test("a date up to a minute late ends with the first reading that shows it", () => {
  const rows = two({
    after: [500, 800],
    change: (r, i) =>
      r.account === "a"
        ? {
            ...r,
            windows: r.windows.map((w, j) =>
              j === 0
                ? {
                    ...w,
                    resetAt: start + (i <= 30 ? 41.5 : 341) * minute,
                  }
                : w
            ),
          }
        : r,
  });
  const own = fill(rows).find((row) => row.at === start + 41 * minute - 1);
  assert.equal(own?.routes[0]?.windows[0]?.remaining, 7000 - 1240);
});

const datedAfter = (end: number) =>
  two({
    after: [3500, 700],
    change: (r, i) =>
      r.account === "a"
        ? {
            ...r,
            windows: r.windows.map((w, j) =>
              j === 0
                ? { ...w, resetAt: i <= 30 ? null : start + end * minute }
                : w
            ),
          }
        : r,
  });
test("use without a date yet belongs to the first date only if that covers it", () => {
  assert.ok(fill(datedAfter(300)).some(isFilled));
  const other = datedAfter(335);
  assert.equal(fill(other), other);
});

test("what is stored does not change", () => {
  const rows = two({ after: [500, 800], end: 35 });
  const before = JSON.stringify(rows);
  assert.ok(fill(rows).some(isFilled));
  assert.equal(JSON.stringify(rows), before);
});

const metered = (when: number): Route => ({
  ...route(when, [0, 0], "meter"),
  model: "other-model",
  provider: "other",
  windows: route(when, [0, (when - start) / hour], "meter").windows.flatMap(
    ({ claudeWindow: _name, ...w }, i) =>
      i === 1
        ? [{ ...w, remaining: Math.round(w.remaining), unit: "tokens" }]
        : []
  ),
});
test("a provider in another unit gets exactly what it got without Claude", () => {
  const cache: LayoutCache = new Map();
  const claude = bookedPool(pools.Claude);
  const historyOf = (both: boolean) =>
    claude.map((row) => {
      const { routes } = asRecorded({
        at: row.at,
        routes: [...(both ? row.routes : []), metered(row.at)],
      });
      return sample(row.at, routes, cache);
    });
  const ask = (both: boolean) => {
    const history = historyOf(both);
    // Exactly two minutes between two readings.
    const input = lose(
      evidenceFor(history, 8, "other", "meter"),
      { from: noon, minutes: 2 },
      false
    );
    const { request } = prepareCapacity(input, [], false, true);
    return {
      filled: filledIn(input).length,
      row: request.providers.find((own) => own.provider === "other"),
    };
  };
  const [mixed, alone] = [ask(true), ask(false)];
  assert.ok(mixed.filled > 0);
  assert.equal(alone.filled, 0);
  assert.equal(
    alone.row?.periods.every((own) => own.complete),
    true
  );
  assert.deepEqual(mixed.row, alone.row);
});

test("what a period took unseen never goes into a plan that says at least", () => {
  const rows = two({ after: [500, 800], end: 35 });
  const { least, rows: own } = fillShortGaps(rows, {
    counted: new Set(["claude"]),
    counters: sealsFor(6),
    reserve: 0.2,
    seen: rows,
    weeks: [{ from: start, to: start + week }],
  });
  const instant = start + 35 * minute - 1;
  assert.ok(own.some((row) => row.at === instant));
  assert.ok(!least.some((row) => row.at === instant));
  assert.equal(least.filter(isFilled).length, 10);
  assert.ok(leftOf(least).every((left) => left === 7000 || left === 10_000));
});

test("beside another gap, a filled one asks for no more than the whole pool", () => {
  const twin = evidenceOf({ ...pools.Claude, busy: 0.8, weeks: 4 });
  const ends = twin.history
    .find((row) => row.at >= noon)
    ?.routes.flatMap((r) => r.windows)
    .find((w) => w.periodMs === five && w.resetAt !== null)?.resetAt;
  // People work on through the first gap, so its end hides some use.
  const filled = { from: (ends ?? 0) - 90_000, minutes: 3 };
  const other = { from: noon + 14 * day, minutes: 40 };
  const lost = lose(lose(twin, filled, false), other, false);
  assert.ok(
    fillShortGaps(lost.history, {
      counted: new Set(["claude"]),
      counters: lost.counters,
      reserve: 0.2,
      seen: lost.history,
      weeks: [{ from: start + week, to: start + 2 * week }],
    }).rows.some(isFilled)
  );
  const [own, whole] = [read(lost), read(twin)];
  assert.equal(own.now?.required, null);
  for (const size of ["now", "twice"] as const) {
    const [least, exact] = [own[size]?.minimumAccounts, whole[size]?.required];
    assert.ok(least !== undefined && least !== null);
    assert.ok(exact !== undefined && exact !== null);
    assert.ok(least <= exact);
  }
});
