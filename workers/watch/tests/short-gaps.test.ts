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
import type { Reading } from "../src/readings.ts";
import { settleBalances } from "../src/settled-balances.ts";
import { fillShortGaps } from "../src/short-gaps.ts";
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
  missing = 2,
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

test("a gap over the end of a week keeps the bound", () => {
  const twin = evidenceOf(pools.Claude);
  const lost = lose(twin, { from: start + week - minute + 1000, minutes: 3 });
  assert.equal(filledIn(lost.history).length, 0);
  staysBound(lost);
});

test("many short gaps within five hours keep the bound", () => {
  const { history } = evidenceOf(pools.Claude);
  const first = history.findIndex((row) => row.at >= noon);
  // Every gap lasts three minutes.
  const lose3 = (many: number) =>
    history.filter((_, i) => {
      const place = i - first;
      return place < 0 || place >= many * 20 || ![1, 2].includes(place % 20);
    });
  assert.equal(filledIn(lose3(10)).length, 20);
  assert.equal(filledIn(lose3(11)).length, 0);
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

test("another provider keeps its gap, and its figures stay the same", () => {
  const stop = { from: noon, minutes: 3 };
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
  const lost = rows.filter((_, i) => i <= from || i > from + 2);
  const own = fill(lost, "codex");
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
test("a lost minute sends no warning that the pool without it would not send", () => {
  const stop = { from: noon, minutes: 3 };
  const told = [0.2, 0.5, 0.8].map((busy) => {
    const twin = evidenceOf(still({ ...pools.Claude, busy }, stop));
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
