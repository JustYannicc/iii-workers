// A pool that loses some minutes is planned like the same pool that lost none, or
// it keeps its bound.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { test } from "vitest";

import { isFilled } from "../src/capture-format.ts";
import type { LayoutCache } from "../src/capture-layout.ts";
import { RecordedMinute } from "../src/contracts.ts";
import { gaugeView } from "../src/gauge-projection.ts";
import { planReadings } from "../src/plan-readings.ts";
import type { Evidence } from "../src/planning.ts";
import { prepareCapacity } from "../src/prepare-capacity.ts";
import { growthBreach, projectCapacity } from "../src/projection.ts";
import { LONGEST_CARRIED_MS } from "../src/readings.ts";
import type { Reading, RouteReading } from "../src/readings.ts";
import { settleBalances } from "../src/settled-balances.ts";
import { fillShortGaps } from "../src/short-gaps.ts";
import { weekAlone } from "../src/week-alone.ts";
import { bookedPool, capturedPool } from "./booked-pools.ts";
import type { BookedPool } from "./booked-pools.ts";
import { minute, route, sample, start } from "./claude-data.ts";
import type { Route } from "./claude-data.ts";
import { codex as codexRoute } from "./codex-pools.ts";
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

const evidenceOf = (pool: BookedPool, history = bookedPool(pool)) =>
  evidenceFor(
    history,
    8,
    pool.provider,
    history.at(-1)?.routes[0]?.account ?? ""
  );

/** The same without the readings between these two. */
const lose = (input: Evidence, { from, minutes }: Stop): Evidence => ({
  ...input,
  history: input.history.filter((row) => !during({ from, minutes }, row.at)),
});
const unsealed = (input: Evidence, bucket: number): Evidence => ({
  ...input,
  counters: input.counters.filter((row) => row.bucket !== bucket),
});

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
    used: request.providers[0]?.periods.flatMap(({ burn, peaks }) => [
      burn,
      ...peaks.map((peak) => peak.demand),
    ]),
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
  // Every week and every five hours, never less than without the gap. What the
  // plan estimates at an end can be a little more.
  assert.equal(own.used?.length, whole.used?.length);
  for (const [i, used] of (own.used ?? []).entries()) {
    const twinUsed = whole.used?.[i] ?? Infinity;
    assert.ok(
      used >= twinUsed && used <= twinUsed + 100,
      `${used} ${twinUsed}`
    );
  }
};

// The plan corrects bookings first, so a balance they lowered is no rise.
const fill = (
  stored: readonly Reading[],
  provider = "claude",
  weeks = [
    { from: start, to: start + week },
    { from: start + week, to: start + 2 * week },
  ]
) =>
  fillShortGaps(settleBalances(planReadings(stored).rows).rows, {
    counted: new Set([provider]),
    reserve: 0.2,
    weeks,
  });
const filledIn = (rows: readonly Reading[], provider?: string) =>
  fill(rows, provider).filter(isFilled);

/** The page says what it said before. */
const staysBound = (input: Evidence) => {
  const { dial, now } = read(input);
  assert.equal(now?.required, null);
  assert.ok(!("sparePercent" in dial) || dial.upperBound === true);
};

for (const name of names) {
  test.each([2, 3])(`${name}: a gap of %i minutes costs nothing`, (minutes) => {
    const twin = evidenceOf(pools[name]);
    same(lose(twin, { from: noon, minutes }), twin);
  });
}

test("a gap of four minutes, or a stop, keeps the bound", () => {
  const twin = evidenceOf(pools.Claude);
  for (const minutes of [4, 20]) {
    const lost = lose(twin, { from: noon, minutes });
    assert.equal(filledIn(lost.history).length, 0);
    staysBound(lost);
  }
});

test("a quarter without its seal keeps the bound, also beside a lost minute", () => {
  const twin = evidenceOf(pools.Claude);
  const lost = lose(twin, { from: noon, minutes: 2 });
  assert.equal(filledIn(lost.history).length, 1);
  staysBound(unsealed(lost, Math.floor(noon / quarter) * quarter));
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

const plain = (rows: readonly Reading[]) =>
  rows.map(({ at, routes }) => [
    at,
    routes.map((r) =>
      r.windows.map((w) => [w.remaining, w.resetAt, w.observedAt])
    ),
  ]);
test("the real capture stores what these pools make up", async () => {
  const stored = await capturedPool(pools.Claude, 70);
  assert.deepEqual(plain(stored), plain(bookedPool(pools.Claude).slice(0, 70)));
  const left = stored.filter((_, i) => i !== 40);
  const rows = fill(left);
  assert.equal(rows.filter(isFilled).length, 1);
  assert.equal(rows.length, stored.length);
});

test("an account that is signed out is stored without limits, whatever the proxy says", async () => {
  // The proxy still gives its limits here. The capture leaves them out.
  const from = start + 20 * minute;
  const stored = await capturedPool(
    {
      ...pools.Claude,
      signedOut: (when, account) => account === 0 && when > from,
    },
    40
  );
  const signedOut = stored.filter((row) =>
    row.routes.some((r) => !r.connected)
  );
  assert.equal(signedOut.length, 19);
  for (const { routes } of signedOut) {
    assert.ok(routes.every((r) => r.connected || r.windows.length === 0));
  }
  // So no gap beside such an account is filled, though both edges say the same.
  assert.equal(filledIn(stored.filter((_, i) => i !== 30)).length, 0);
  assert.equal(filledIn(stored.filter((_, i) => i !== 10)).length, 1);
});

test("a stored account that somebody holds back can't have limits", () => {
  const held = {
    ...route(start, [100, 100], "a"),
    connected: false,
    healthy: false,
    hold: { kind: "admin_disconnected" },
  };
  assert.throws(() => sample(start, [held]), {
    message: "Private quota history unavailable",
  });
  const [own] = sample(start, [{ ...held, windows: [] }]).routes;
  assert.equal(own?.windows.length, 0);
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
  /** How late the last capture before the gap ran. */
  readonly late?: number;
}
const count = 80;
const two = ({
  after = [3000, 600],
  before = [3000, 600],
  change = (r) => r,
  end = 200,
  late = 0,
  missing = 2,
  weekEnd = 9000,
}: Two) => {
  const cache: LayoutCache = new Map();
  const rows = Array.from({ length: count }, (_, i) => {
    const at = start + i * minute + 1000 + (i === 30 ? late : 0);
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
const leftOf = (rows: readonly Reading[], limit = 0) =>
  rows.flatMap((row) =>
    isFilled(row) ? [row.routes[0]?.windows[limit]?.remaining ?? -1] : []
  );

test("a limit that goes on keeps its last balance until the next reading", () => {
  assert.deepEqual(leftOf(fill(two({ after: [4500, 900] }))), [7000, 7000]);
});

test("a period that ended before the next capture is over in the gap", () => {
  // Nobody would have read it again, with or without the gap.
  const rows = two({ after: [500, 700], end: 31 });
  assert.deepEqual(leftOf(fill(rows)), [10_000, 10_000]);
});

test("after a late capture the next one is due sooner than in a minute", () => {
  // It ends 46 seconds after the last reading, but the next one was due after 35.
  const end = 31.2;
  assert.equal(filledIn(two({ end, late: 25_000 })).length, 0);
  assert.equal(filledIn(two({ end: 31, late: 25_000 })).length, 2);
});

test("a period that ended later can hide use, even if the week stood still", () => {
  // The week shows whole percents, and one of them can be 15 of five hours.
  for (const after of [
    [0, 600],
    [500, 700],
  ] as const) {
    assert.equal(filledIn(two({ after, end: 32 })).length, 0);
  }
});

test("an empty period that ended in the gap can hide nothing", () => {
  const rows = two({ after: [0, 600], before: [10_000, 600], end: 32 });
  assert.deepEqual(leftOf(fill(rows)), [0, 10_000]);
});

const unproven = {
  "a balance that rose without its date": { after: [1500, 600] },
  "a fall of more than the reserve leaves": {
    after: [9500, 1900],
    before: [1000, 200],
  },
  "a gap of four minutes": { missing: 3 },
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
  "an account that somebody holds back after it": {
    change: (r, i) =>
      i > 30 && r.account === "b"
        ? {
            ...r,
            connected: false,
            healthy: false,
            hold: { kind: "admin_disconnected" },
            windows: [],
          }
        : r,
  },
  "another plan": {
    change: (r, i) =>
      i > 30 && r.account === "b" ? { ...r, maxStreams: 2 } : r,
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
  "a week that ended after the next capture": { after: [3000, 0], weekEnd: 32 },
} satisfies Record<string, Two>;
for (const [what, own] of Object.entries<Two>(unproven)) {
  test(`${what}: the gap stays`, () => {
    assert.equal(filledIn(two(own)).length, 0);
  });
}

test("the minute after a gap that lacks an account belongs to it", () => {
  const rows = two({
    after: [3500, 700],
    change: (r, i) =>
      i === 32 && r.account === "b"
        ? { ...r, healthy: false, unavailable: true, windows: [] }
        : r,
    missing: 1,
  });
  const own = fill(rows);
  assert.equal(own.filter(isFilled).length, 2);
  assert.equal(own.length, count);
});

test("an account that waits after a refusal was read all the same", () => {
  const rows = two({
    change: (r, i) =>
      i > 28 && r.account === "b" ? { ...r, healthy: false } : r,
  });
  assert.equal(filledIn(rows).length, 2);
});

test("a gap over the end of a week keeps the bound", () => {
  const twin = evidenceOf(pools.Claude);
  const lost = lose(twin, { from: start + week - minute + 1000, minutes: 3 });
  assert.equal(filledIn(lost.history).length, 0);
  staysBound(lost);
});

test("each of several gaps counts by itself", () => {
  const twin = evidenceOf(pools.Claude);
  let lost = twin;
  for (const later of [0, 10, 24 * 60]) {
    lost = lose(lost, { from: noon + later * minute, minutes: 3 });
  }
  assert.equal(filledIn(lost.history).length, 6);
  same(lost, twin);
});

test("a carried balance never looks too old for the plan", () => {
  const cache: LayoutCache = new Map();
  // The last answer was 71 seconds old, and the capture after the gap ran late.
  const rows = [28, 29, 30, 33.4, 34].map((i) => {
    const when = start + i * minute + 1000;
    const own = route(when, [100, 100], "a");
    const seen = i === 30 ? when - 71_000 : when;
    return sample(
      when,
      [
        {
          ...own,
          windows: own.windows.map((w) => ({ ...w, observedAt: seen })),
        },
      ],
      cache
    );
  });
  const own = fill(rows).filter(isFilled);
  assert.equal(own.length, 3);
  for (const { at: when, routes } of own) {
    for (const w of routes.flatMap((r) => r.windows)) {
      assert.ok(when - w.observedAt < LONGEST_CARRIED_MS);
    }
  }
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
  assert.equal(filledIn(datedAfter(300)).length, 2);
  assert.equal(filledIn(datedAfter(335)).length, 0);
});

test("what is stored does not change", () => {
  const rows = two({ after: [3500, 700] });
  const before = JSON.stringify(rows);
  assert.equal(filledIn(rows).length, 2);
  assert.equal(JSON.stringify(rows), before);
});

test("beside a longer gap a filled one asks for no more than the whole pool", () => {
  const twin = evidenceOf({ ...pools.Claude, busy: 0.8, weeks: 4 });
  const lost = lose(lose(twin, { from: noon, minutes: 2 }), {
    from: noon + 14 * day,
    minutes: 40,
  });
  const [own, whole] = [read(lost), read(twin)];
  assert.equal(own.now?.required, null);
  for (const size of ["now", "twice"] as const) {
    const [least, exact] = [own[size]?.minimumAccounts, whole[size]?.required];
    assert.ok(least !== undefined && least !== null);
    assert.ok(exact !== undefined && exact !== null);
    assert.ok(least <= exact);
  }
});

const codexPool = pools["Codex with a week alone"];
// Why the gap of one provider at noon stays: two of its four accounts are gone
// from then on, or its weeks end at another time.
const faults = {
  accounts: (routes: readonly RouteReading[]) => routes.slice(0, 2),
  dates: (routes: readonly RouteReading[]) =>
    routes.map((r) => ({
      ...r,
      windows: r.windows.map((w) => ({
        ...w,
        resetAt:
          w.periodMs === week && w.resetAt !== null
            ? w.resetAt + 10 * minute
            : w.resetAt,
      })),
    })),
};
// The other provider can be there too.
const beside = (
  own: "claude" | "codex",
  both: boolean,
  minutes: number,
  fault: keyof typeof faults
) => {
  const cache: LayoutCache = new Map();
  const [mine, others] =
    own === "codex" ? [codexPool, pools.Claude] : [pools.Claude, codexPool];
  const otherRows = bookedPool(others);
  const history = bookedPool(mine).map((row, i) => {
    const { routes } = asRecorded({
      at: row.at,
      routes: [
        ...(both ? (otherRows[i]?.routes ?? []) : []),
        ...(row.at > noon ? faults[fault](row.routes) : row.routes),
      ],
    });
    return sample(row.at, routes, cache);
  });
  const input = lose(evidenceOf(mine, history), { from: noon, minutes });
  const { prices } = evidenceOf(others, otherRows).policy;
  const { request } = prepareCapacity(
    {
      ...input,
      policy: {
        ...input.policy,
        prices: [...input.policy.prices, ...prices],
      },
    },
    [],
    false,
    true
  );
  return {
    history: input.history,
    row: JSON.stringify(request.providers.find((p) => p.provider === own)),
  };
};
// Two readings exactly two minutes apart are a special case.
test.each([
  ["codex", 2, "accounts"],
  ["codex", 3, "accounts"],
  ["claude", 2, "accounts"],
  ["claude", 2, "dates"],
  ["claude", 3, "dates"],
] as const)(
  "%s with a gap of %i minutes and other %s gets what it got before",
  (own, minutes, fault) => {
    const [both, alone] = [
      beside(own, true, minutes, fault),
      beside(own, false, minutes, fault),
    ];
    const other = own === "codex" ? "claude" : "codex";
    assert.ok(filledIn(both.history, other).length > 0);
    assert.equal(filledIn(both.history, own).length, 0);
    assert.equal(both.row, alone.row);
  }
);

test("another provider keeps its waits in a minute that lacks an account", () => {
  const cache: LayoutCache = new Map();
  const rows = Array.from({ length: 6 }, (_, i) => {
    const when = start + (60 + i) * minute + 1000;
    const lacks = { healthy: false, unavailable: true, windows: [] } as const;
    const dates = [null, start + week] as const;
    return sample(
      when,
      [
        route(when, [100, 100], "a"),
        { ...route(when, [100, 100], "b"), ...(i === 3 && lacks) },
        codexRoute(when, "c", [0, 100], dates),
        { ...codexRoute(when, "d", [0, 100], dates), healthy: i !== 3 },
      ],
      cache
    );
  }).filter((_, i) => i !== 2);
  const own = fillShortGaps(settleBalances(planReadings(rows).rows).rows, {
    counted: new Set(["claude"]),
    reserve: 0.2,
    weeks: [{ from: start, to: start + week }],
  }).filter(isFilled);
  assert.deepEqual(
    own.map((row) =>
      row.routes.flatMap((r) => (r.waits === true ? [r.account] : []))
    ),
    [[], ["d"]]
  );
});

test("two providers with a gap each are filled by themselves", () => {
  const cache: LayoutCache = new Map();
  const [claude, codex] = [bookedPool(pools.Claude), bookedPool(codexPool)];
  const rows = claude.map((row, i) => {
    // Codex lacks an account in the minute after the lost one.
    const later = row.at > noon + minute && row.at <= noon + 2 * minute;
    const { routes } = asRecorded({
      at: row.at,
      routes: [
        ...row.routes,
        ...(codex[i]?.routes ?? []).map((r, a) =>
          later && a === 0
            ? { ...r, healthy: false, unavailable: true, windows: [] }
            : r
        ),
      ],
    });
    return sample(row.at, routes, cache);
  });
  const lost = rows.filter(
    (row) => !during({ from: noon, minutes: 2 }, row.at)
  );
  const own = fillShortGaps(settleBalances(planReadings(lost).rows).rows, {
    counted: new Set(["claude", "codex"]),
    reserve: 0.2,
    weeks: [{ from: start + week, to: start + 2 * week }],
  }).filter(isFilled);
  assert.equal(own.length, 2);
  for (const { routes } of own) {
    assert.equal(routes.length, 8);
    assert.ok(routes.every((r) => r.windows.length > 0));
  }
});

test("a filled minute confirms no booking for what the week alone needs", () => {
  const rows = bookedPool({
    ...pools["Codex with a week alone"],
    accounts: 2,
    booked: 900,
  });
  const from = rows.findIndex((row) => row.at >= noon);
  const lost = rows.filter((_, i) => i <= from || i > from + 2);
  const own = fill(lost, "codex");
  assert.ok(own.some(isFilled));
  const spans = [{ from: start + week, to: start + 2 * week }];
  const [least = 0] = weekAlone(own, spans);
  const [all = 0] = weekAlone(rows, spans);
  assert.ok(least > 0);
  assert.ok(least <= all);
});

test("a filled gap keeps an account known whose answers lie further apart", () => {
  const cache: LayoutCache = new Map();
  const rows = Array.from({ length: 60 }, (_, i) => {
    const when = start + i * minute + 1000;
    const used = i <= 30 ? 100 * Math.min(10, i) : 2000;
    // The last answer before the gap was 71 seconds old.
    const seen = i === 30 ? when - 71_000 : when;
    const own = codexRoute(when, "a", [0, used], [start + five, start + week]);
    return sample(
      when,
      [
        {
          ...own,
          windows: own.windows.map((w) => ({ ...w, observedAt: seen })),
        },
      ],
      cache
    );
  }).filter((_, i) => i <= 30 || i > 32);
  const own = fill(rows, "codex");
  assert.equal(own.filter(isFilled).length, 2);
  const [least] = weekAlone(own, [{ from: start, to: start + week }]);
  // Not what was confirmed in the first four minutes, and one point less for
  // rounding.
  assert.equal(least, 2000 - 200 - 100);
});

const warns = (input: Evidence) => {
  const { request, verify } = prepareCapacity(input, [], false);
  return growthBreach(request, "claude", verify)?.breach === true;
};
test("a lost minute sends no warning that the pool without it would not send", () => {
  const stop = { from: noon, minutes: 3 };
  const told = [0.2, 0.5, 0.8].map((busy) => {
    const twin = evidenceOf({ ...pools.Claude, busy });
    return [warns(lose(twin, stop)), warns(twin)];
  });
  assert.ok(told.every(([own, whole]) => own === false || whole === true));
  assert.ok(told.some(([, whole]) => whole === true));
  assert.ok(told.some(([, whole]) => whole === false));
});

const metered = (when: number): Route => ({
  ...route(when, [0, 0], "meter"),
  model: "other-model",
  provider: "other",
  // Some of it is used just in the gap.
  windows: route(
    when,
    [0, (when - start) / hour + (when > noon ? 500 : 0)],
    "meter"
  ).windows.flatMap(({ claudeWindow: _name, ...w }, i) =>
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
    const input = lose(evidenceFor(history, 8, "other", "meter"), {
      from: noon,
      minutes: 2,
    });
    const { request } = prepareCapacity(input, [], false, true);
    return {
      filled: filledIn(input.history).length,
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
