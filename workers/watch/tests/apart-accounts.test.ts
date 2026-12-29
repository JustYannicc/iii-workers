// A Claude seat without a weekly limit for all models. The others keep the
// figures they would have without it, and nobody takes them for the whole pool.
import assert from "node:assert/strict";

import { Effect, Schema } from "effect";
import { ForecastView } from "health-contract/forecast-view";
import { forGaugeReader, GaugeView } from "health-contract/gauges";
import { test } from "vitest";

import { alerts } from "../src/alarms.ts";
import { keepApart, seatShare } from "../src/apart-accounts.ts";
import { published } from "../src/capacity-forecast.ts";
import { recapture, withoutAccounts } from "../src/capture-format.ts";
import type { LayoutCache } from "../src/capture-layout.ts";
import { gaugeView } from "../src/gauge-projection.ts";
import { gaugePlan, reuseGauges } from "../src/gauge-reuse.ts";
import type { Evidence } from "../src/planning.ts";
import { prepareCapacity } from "../src/prepare-capacity.ts";
import { growthBreach, projectCapacity } from "../src/projection.ts";
import type { Reading, RouteReading } from "../src/readings.ts";
import { settleBalances } from "../src/settled-balances.ts";
import { evidenceFor, readPool } from "./session-pools.ts";

const people = 5;
const pool = { accounts: 4, people, rate: () => 3, weeks: 2 } as const;
const seat = "account-3";
const { history } = readPool(pool);

const changed = (
  account: string,
  change: (route: RouteReading) => RouteReading,
  rows: readonly Reading[] = history,
  [from, until]: readonly [from: number, until: number] = [0, rows.length]
) => {
  const cache: LayoutCache = new Map();
  return rows.map((row, i) =>
    i >= from && i < until
      ? recapture(
          row,
          row.routes.map((r) => (r.account === account ? change(r) : r)),
          cache
        )
      : row
  );
};
const weekless = (route: RouteReading): RouteReading => ({
  ...route,
  windows: route.windows.filter((w) => w.claudeWindow !== "seven_day"),
});
const withSeat = changed(seat, weekless);
const others = history.map(withoutAccounts("claude", new Set([seat])));

const planned = (
  rows: readonly Reading[],
  { added = [3], named = "account-0" } = {}
) => {
  const evidence = evidenceFor(rows, people, "claude", named);
  const { request, verify } = prepareCapacity(evidence, added, false, true);
  return projectCapacity(request, verify, "exhausted");
};
const claudeIn = (projection: ReturnType<typeof planned>) =>
  projection.stages.map((stage) => stage.providers[0]);
const dialOf = (evidence: Evidence) =>
  gaugeView(prepareCapacity(evidence, [], true));

test("a seat without a week leaves the count of the others as it is", () => {
  const [now] = claudeIn(planned(withSeat));
  const [alone] = claudeIn(planned(others));
  assert.equal(alone?.quality, "ready");
  assert.deepEqual(
    { ...now, monthlyUsd: null },
    { ...alone, apart: 1, monthlyUsd: null }
  );
  assert.equal(now?.paid, 3);
});

test("a lost minute beside a seat changes nothing, whichever place the seat has", () => {
  for (const name of ["account-0", seat]) {
    const rows = changed(name, weekless);
    const named = name === seat ? "account-0" : seat;
    const [whole] = claudeIn(planned(rows, { named }));
    const [lost] = claudeIn(
      planned(
        rows.filter((_, i) => i !== 15_000),
        { named }
      )
    );
    assert.equal(whole?.quality, "ready");
    assert.deepEqual(lost, whole);
  }
});

test("beside such a seat, more people get the reason instead of a count", () => {
  const { stages } = planned(withSeat);
  const later = stages[1]?.providers[0];
  assert.equal(later?.quality, "review");
  assert.equal(later.required, null);
  assert.equal(later.minimumAccounts, undefined);
  assert.equal(
    later.reason,
    "A larger team cannot be sized beside an account without a weekly limit"
  );
  // Above the exact limit, the row says so like every other.
  const { request, verify } = prepareCapacity(
    evidenceFor(withSeat, people),
    [700],
    false,
    true
  );
  const [, far] = claudeIn(projectCapacity(request, verify, "only"));
  assert.equal(far?.exactNotComputed, true);
  assert.equal(far.minimumAccounts, undefined);
  // Nobody knows what the seat costs.
  assert.deepEqual(
    stages.map((stage) => stage.monthEndUsd),
    [null, null]
  );
  assert.equal(planned(others).stages[1]?.providers[0]?.quality, "ready");
});

test("the dial shows the others and how many are kept apart", () => {
  const [dial] = dialOf(evidenceFor(withSeat, people)).providers;
  const [alone] = dialOf(evidenceFor(others, people)).providers;
  assert.ok(alone && "sparePercent" in alone);
  assert.deepEqual(dial, { ...alone, apart: 1 });
});

test("a dial is reused while the seat beside it rests", () => {
  const rows = [
    ...withSeat.slice(0, -1),
    ...changed(
      seat,
      (r) => ({ ...weekless(r), healthy: false }),
      history.slice(-1)
    ),
  ];
  const evidence = evidenceFor(rows, people);
  const prepared = prepareCapacity(evidence, [], true);
  const context = { ...evidence, roster: { ...evidence.roster, cutoff: null } };
  const view = gaugeView(prepared);
  const last = rows.at(-1);
  assert.ok(last);
  const live = [{ ...last, regular: true }];
  const plan = gaugePlan(view, context, prepared.captured);
  const reused = reuseGauges(plan, context, live, null);
  const [before] = view.providers;
  const [after] = reused?.providers ?? [];
  assert.ok(before && "sparePercent" in before);
  assert.ok(after && "sparePercent" in after);
  assert.equal(after.apart, 1);
  assert.equal(after.sparePercent, before.sparePercent);
});

test("a pool of such seats alone gets a reason and no figures", () => {
  let rows = history;
  for (const account of [0, 1, 2, 3]) {
    rows = changed(`account-${account}`, weekless, rows);
  }
  const reason = "No Claude account has a weekly limit for all models";
  const [now] = claudeIn(planned(rows));
  assert.deepEqual([now?.required, now?.reason, now?.apart], [null, reason, 4]);
  const [dial] = dialOf(evidenceFor(rows, people)).providers;
  assert.ok(dial && "reason" in dial);
  assert.deepEqual([dial.reason, dial.apart], [reason, 4]);
});

test("a seat that gets a week later stays apart while the plan holds older readings", () => {
  const rows = changed(seat, weekless, history, [0, 100]);
  const [now] = claudeIn(planned(rows));
  assert.equal(now?.apart, 1);
  assert.equal(now.required, claudeIn(planned(others))[0]?.required);
});

// The last minutes of the history, in which something happens to the seat.
const since = withSeat.length - 25;
const later = (change: (route: RouteReading) => RouteReading, from = since) =>
  changed(seat, change, withSeat, [from, withSeat.length]);
const signedOut = (r: RouteReading): RouteReading => ({
  ...r,
  connected: false,
  healthy: false,
  windows: [],
});
const unread = (r: RouteReading): RouteReading => ({
  ...r,
  healthy: false,
  unavailable: true,
  windows: [],
});

test("a seat that left or is signed out does no share, so there is no count", () => {
  const strip = withoutAccounts("claude", new Set([seat]));
  const left = withSeat.map((row, i) => (i < since ? row : strip(row)));
  for (const rows of [left, later(signedOut)]) {
    const [now] = claudeIn(planned(rows));
    assert.deepEqual([now?.apart, now?.required], [undefined, null]);
    assert.equal(now?.quality, "learning");
    const [dial] = dialOf(evidenceFor(rows, people)).providers;
    assert.ok(dial && !("sparePercent" in dial), JSON.stringify(dial));
  }
});

test("the weeks after a seat has left count, and those with it do not", () => {
  const strip = withoutAccounts("claude", new Set([seat]));
  const full = readPool({ ...pool, weeks: 4 }).history;
  const rows = changed(seat, weekless, full).map((row, i) =>
    i < 10_000 ? row : strip(row)
  );
  const [now] = claudeIn(planned(rows, { added: [] }));
  assert.equal(now?.quality, "ready");
  assert.equal(now.apart, undefined);
  assert.equal(keepApart(rows).rows[9999]?.routes.length, 0);
  assert.equal(keepApart(rows).rows[10_000]?.routes.length, 3);
});

test("a seat that could not be read for a while stays apart, but not for an hour", () => {
  const [short, long] = [25, 90].map((minutes) =>
    keepApart(later(unread, withSeat.length - minutes))
  );
  assert.equal(short?.seats.size, 1);
  assert.equal(long?.seats.size, 0);
});

test("a failed capture says nothing about the accounts of a pool", () => {
  const last = withSeat.at(-1);
  assert.ok(last);
  const failed = { at: last.at + 60_000, routes: [], unavailable: true };
  const kept = keepApart([...withSeat, failed]);
  assert.deepEqual([kept.seats.size, kept.others], [1, true]);
  const [now] = claudeIn(planned([...withSeat, failed]));
  const [alone] = claudeIn(planned([...others, failed]));
  assert.equal(now?.reason, alone?.reason);
});

// The size of the team from some minutes after the start of the readings on.
type Sizes = readonly (readonly [from: number, enrolled: number])[];
const beside = (
  sizes: Sizes,
  rows: readonly Reading[] = withSeat,
  reserve = 0.2
) => {
  const evidence = evidenceFor(rows, people);
  const [team] = evidence.roster.intervals;
  assert.ok(team);
  const at = (minutes: number) => team.from + minutes * 60_000;
  const intervals = sizes.map(([from, enrolled], i) => {
    const next = sizes[i + 1];
    const to = next ? at(next[0]) : null;
    return { ...team, enrolled, from: at(from), to };
  });
  const first = intervals[0]?.from ?? team.from;
  const grown = {
    ...evidence,
    policy: { ...evidence.policy, reserve },
    roster: { intervals, since: first },
  };
  const { request, verify } = prepareCapacity(grown, [], false, true);
  const projection = projectCapacity(request, verify, "exhausted");
  const [now] = claudeIn(projection);
  const [dial] = dialOf(grown).providers;
  const breach = growthBreach(request, "claude", verify);
  return { breach, dial, now, projection };
};
const end = history.length;
const day = 1440;
const cameNow: Sizes = [
  [0, 5],
  [end - 10, 9],
];
const cameForADay: Sizes = [
  [0, 5],
  [6.5 * day, 9],
  [7.5 * day, 5],
  [end - 10, 9],
];
const smallerForADay: Sizes = [
  [0, 9],
  [6.5 * day, 5],
  [7.5 * day, 9],
];
const oneMore: Sizes = [
  [0, 20],
  [end - 10, 21],
];

test.each([
  ["came just now", cameNow],
  ["came for a day and came back", cameForADay],
])("people who %s get no count beside a seat", (_name, sizes) => {
  const reason = "The team grew beside an account without a weekly limit";
  const { breach, dial, now } = beside(sizes);
  assert.deepEqual([now?.required, now?.reason, now?.apart], [null, reason, 1]);
  assert.ok(dial && "reason" in dial);
  assert.deepEqual([dial.reason, dial.apart], [reason, 1]);
  // The others alone may still run short, and that warning stays.
  assert.equal(breach?.missedReservePeriods, 2);
});

test.each([
  ["a team that was smaller for a day", smallerForADay],
  ["one more among twenty", oneMore],
])("%s keeps its count beside a seat", (_name, sizes) => {
  const { dial, now } = beside(sizes);
  assert.equal(now?.quality, "ready");
  assert.ok(dial && "sparePercent" in dial);
});

test("refused work beside a seat proves no minimum for a larger team", () => {
  const evidence = evidenceFor(withSeat, people);
  const counters = evidence.counters.map((row) => ({
    ...row,
    blocked: 1,
    provider: "claude",
  }));
  assert.ok(counters.length > 0);
  const { request, verify } = prepareCapacity(
    { ...evidence, counters },
    [3],
    false,
    true
  );
  const [now, larger] = claudeIn(projectCapacity(request, verify, "exhausted"));
  assert.ok(now?.minimumAccounts !== undefined);
  assert.equal(larger?.minimumAccounts, undefined);
  assert.equal(larger?.required, null);
});

test("a bound from older weeks slips through for no team that has grown", () => {
  const reason = "The team grew beside an account without a weekly limit";
  // Ten minutes are missing in the last of three weeks.
  const longer = readPool({ ...pool, weeks: 3 }).history;
  const holed = changed(seat, weekless, longer).filter(
    (_row, i) => i < 25_000 || i >= 25_010
  );
  // An ordinary account could not be read for ten minutes in each week.
  const dim = (rows: readonly Reading[], from: number) =>
    changed("account-1", unread, rows, [from, from + 10]);
  const patchy = dim(dim(withSeat, 3000), 13_000);
  for (const rows of [holed, patchy]) {
    const usual = beside([[0, 5]], rows).dial;
    assert.ok(usual && "upperBound" in usual, JSON.stringify(usual));
    const { dial, now } = beside(
      [
        [0, 5],
        [rows.length - 10, 9],
      ],
      rows
    );
    assert.deepEqual([now?.minimumAccounts, now?.reason], [undefined, reason]);
    assert.ok(dial && "reason" in dial, JSON.stringify(dial));
    assert.equal(dial.reason, reason);
  }
});

const from20 = (to: number): Sizes => [
  [0, 20],
  [end - 10, to],
];

test.each([
  // It does three times the work of the only other account in use.
  { grows: false, name: "did much of the work", rate: 3 },
  { grows: true, name: "was hardly used", rate: 0 },
])(
  "beside a seat that $name, a tenth more people count: $grows",
  ({ grows, rate }) => {
    const rates = {
      ...pool,
      rate: (_week: number, i: number) => [1, 0, 0, rate][i] ?? 0,
    };
    const rows = changed(seat, weekless, readPool(rates).history);
    assert.equal(beside(from20(20), rows).now?.quality, "ready");
    const { now } = beside(from20(22), rows);
    assert.equal(now?.apart, 1);
    assert.equal(now.quality, grows ? "ready" : "review");
  }
);

const idle = (_week: number, i: number) => (i === 3 ? 0 : 1);
// The seat does three times the work of the only other account in use.
const seatHeavy = (_week: number, i: number) => [1, 0, 0, 3][i] ?? 0;

// A booking of one percent that has finished lowers a balance until the next
// answer knows the real use. Where requests keep ending, some booking stays.
const booked = (rows: readonly Reading[], minutes: number) => {
  const cache: LayoutCache = new Map();
  return rows.map((row, i) =>
    i % 7 < minutes
      ? recapture(
          row,
          row.routes.map((r) => ({
            ...r,
            windows: r.windows.map((w) =>
              r.account === seat || w.claudeWindow !== "five_hour"
                ? w
                : { ...w, remaining: Math.max(0, w.remaining - 100) }
            ),
          })),
          cache
        )
      : row
  );
};

const both = (rows: readonly Reading[]) => ({
  captured: rows,
  settled: settleBalances(rows).rows,
});
const shareIn = (rows: readonly Reading[], names: ReadonlySet<string>) =>
  seatShare(both(rows), names, [{ from: 0, to: Infinity }]);

test.each([1, 2, 3])(
  "bookings that stay for %i minutes do not make the share of a seat smaller",
  (minutes) => {
    const seats = new Set([seat]);
    const plain = shareIn(withSeat, seats);
    const share = shareIn(booked(withSeat, minutes), seats);
    assert.ok(Math.abs(share / plain - 1) < 0.02, `${share} for ${plain}`);
  }
);

test("bookings do not let the team grow further beside a busy seat", () => {
  const { history: worked } = readPool({ ...pool, rate: seatHeavy });
  const rows = changed(seat, weekless, worked);
  for (const minutes of [0, 3]) {
    const own = booked(rows, minutes);
    assert.equal(beside(from20(20), own).now?.quality, "ready");
    assert.equal(beside(from20(21), own).now?.quality, "review");
  }
});

// What a seat shows of its five hours, in minutes after the first reading, and
// when they end. Another account uses a tenth of its own meanwhile.
type Shown = readonly [after: number, left: number, ends: number | null];
const thousandths = (steps: readonly Shown[]) => {
  // The second minute of a made-up pool has no readings.
  const readable = withSeat.slice(2);
  const start = readable[0]?.at ?? 0;
  const cache: LayoutCache = new Map();
  // The other account's use counts once further readings confirm it.
  const [closing, final, until] = steps.at(-1) ?? [0, 0, null];
  const more = [1, 2, 3, 4, 5].map((i): Shown => [closing + i, final, until]);
  const rows = [...steps, ...more].map(([after, left, ends], i) => {
    const row = readable[after];
    assert.ok(row);
    const { at } = row;
    const routes = row.routes.map((r) => ({
      ...r,
      observedAt: at,
      windows: r.windows.map((w) => ({
        ...w,
        observedAt: at,
        remaining: r.account === "account-0" && i > 0 ? 9000 : 10_000,
        resetAt: null,
        ...(r.account === seat && {
          remaining: left,
          resetAt: ends === null ? null : start + ends * 60_000,
        }),
      })),
    }));
    return recapture(row, routes, cache);
  });
  return shareIn(rows, new Set([seat])) * 1000;
};

test.each<{ name: string; steps: readonly Shown[]; used: number }>([
  {
    name: "its date came a minute late",
    steps: [
      [0, 10_000, null],
      [1, 7000, null],
      [2, 7000, 302],
    ],
    used: 3000,
  },
  {
    name: "others began while it could not be read",
    steps: [
      [0, 10_000, null],
      [1, 7000, null],
      [400, 9000, 690],
      [401, 9000, 690],
    ],
    used: 4000,
  },
  {
    name: "the limit was refilled before its date and lost it",
    steps: [
      [0, 10_000, null],
      [1, 3000, 299],
      [60, 10_000, null],
      [61, 9000, 360],
    ],
    used: 8000,
  },
  {
    name: "it was refilled right after fast use and kept its date",
    steps: [
      [0, 10_000, null],
      [1, 3000, 299],
      [2, 3000, 299],
      [3, 10_000, 299],
      [4, 9000, 299],
    ],
    used: 8000,
  },
  {
    name: "a request was booked right after such a refill",
    steps: [
      [0, 10_000, null],
      ...[1, 2, 3, 4].map((after) => [after, 3000, 299] as const),
      [5, 9900, 299],
      [6, 9900, 299],
    ],
    used: 7100,
  },
  {
    name: "a booking was open in the first reading",
    steps: [
      [0, 6900, 299],
      [1, 7000, 299],
      [2, 6000, 299],
    ],
    used: 1000,
  },
  {
    name: "the limit was refilled before its date and kept it",
    steps: [
      [0, 10_000, null],
      ...[1, 2, 3, 4, 5, 6].map((after) => [after, 3000, 299] as const),
      [60, 10_000, 299],
      [61, 9000, 299],
    ],
    used: 8000,
  },
  {
    name: "they ended and others began",
    steps: [
      [0, 10_000, null],
      [1, 7000, 299],
      [300, 10_000, null],
      [310, 9000, 609],
    ],
    used: 4000,
  },
])("five hours of a seat count once: $name", ({ steps, used }) => {
  assert.equal(Math.round(thousandths(steps)), used);
});

// The seat and one other account each use 3000 of the same five hours. What the
// other one shows for a reading or two must not count its use again.
test.each<{ name: string; odd: readonly (readonly [number, number | null])[] }>(
  [
    { name: "loses its date", odd: [[7000, null]] },
    { name: "looks unused", odd: [[10_000, null]] },
    { name: "looks whole", odd: [[10_000, 299]] },
    {
      name: "moves its date",
      odd: Array.from({ length: 20 }, () => [7000, 296] as const),
    },
  ]
)("the use of another account counts once when it $name", ({ odd }) => {
  const steady = Array.from({ length: 12 }, () => [7000, 299] as const);
  const shown = [[10_000, null] as const, ...steady, ...odd, ...steady];
  const readable = withSeat.slice(2);
  const origin = readable[0]?.at ?? 0;
  const cache: LayoutCache = new Map();
  const rows = shown.map(([left, ends], i) => {
    const row = readable[i];
    assert.ok(row);
    const { at } = row;
    const routes = row.routes.map((r) => {
      const own = r.account === "account-0" ? ([left, ends] as const) : null;
      const [remaining, until] =
        own ?? (r.account === seat && i > 0 ? [7000, 299] : [10_000, null]);
      const resetAt = until === null ? null : origin + until * 60_000;
      const windows = r.windows.map((w) => ({
        ...w,
        observedAt: at,
        remaining,
        resetAt,
      }));
      return { ...r, observedAt: at, windows };
    });
    return recapture(row, routes, cache);
  });
  assert.equal(shareIn(rows, new Set([seat])), 1);
});

test("without a reserve, an idle seat still allows a tenth and no more", () => {
  const { history: quiet } = readPool({ ...pool, rate: idle });
  const rows = changed(seat, weekless, quiet);
  assert.equal(beside(from20(22), rows, 0).now?.quality, "ready");
  assert.equal(beside(from20(40), rows, 0).now?.required, null);
});

test("the share of a seat is what its five-hour limit counts for each unit of the others", () => {
  const seats = new Set([seat]);
  const [first, last] = [withSeat[0], withSeat.at(-1)];
  assert.ok(first && last);
  const weeks = [{ from: first.at, to: last.at }];
  const share = seatShare(both(withSeat), seats, weeks);
  assert.ok(share > 0.25 && share < 0.42, `${share}`);
  // A week in which it was not read, or in which nobody else worked.
  assert.equal(seatShare(both(others), seats, weeks), Infinity);
  assert.equal(seatShare(both(withSeat), seats, []), Infinity);
  const alone = new Set(["account-0", "account-1", "account-2", seat]);
  assert.equal(seatShare(both(withSeat), alone, weeks), Infinity);
});

test("a warning about the reserve goes out while the team has outgrown the count", () => {
  const { projection } = beside(cameNow);
  const signals = alerts({
    annualLimit: null,
    breaches: new Set(["claude"]),
    failures: null,
    missing: false,
    projection,
    status: {
      asOf: 1,
      incidents: [],
      providers: [
        {
          deficit: null,
          exhaustionAt: null,
          healthy: 3,
          nextResetAt: null,
          paid: 3,
          provider: "claude",
          state: "healthy",
          unit: null,
        },
      ],
    },
  });
  assert.deepEqual(
    signals.map((row) => row.kind),
    ["reserve"]
  );
});

test("a new pool with a seat is learning, its team has not grown", () => {
  const { dial, now } = beside([[9 * day, 5]]);
  assert.equal(now?.quality, "learning");
  assert.equal(dial?.state, "learning");
});

test("a seat that rests after a refusal stays apart, and one without any limit is unread", () => {
  const recent = history.slice(-3);
  const resting = changed(
    seat,
    (r) => ({ ...weekless(r), healthy: false }),
    recent
  );
  assert.equal(keepApart(resting).seats.size, 1);
  const unreadable = changed(
    seat,
    (r) => ({
      ...r,
      healthy: false,
      unavailable: true,
      windows: [],
    }),
    recent
  );
  assert.equal(keepApart(unreadable).seats.size, 0);
  const gone = changed(
    seat,
    (r) => ({
      ...weekless(r),
      connected: false,
    }),
    recent
  );
  assert.equal(keepApart(gone).seats.size, 0);
  // A five-hour limit alone does not prove that no week is missing.
  const alone = changed(
    seat,
    (r) => ({
      ...r,
      windows: r.windows.slice(0, 1),
    }),
    recent
  );
  assert.equal(alone.at(-1)?.routes.at(-1)?.windows[0]?.periodMs, 18_000_000);
  assert.equal(keepApart(alone).seats.size, 0);
});

test("without such a seat every reading stays the same object", () => {
  const { rows, seats } = keepApart(history);
  assert.equal(seats.size, 0);
  assert.equal(rows, history);
});

test("new accounts cannot be copied from such a seat", () => {
  // The pool of the others is large enough for the people it has today.
  const [enough] = claudeIn(planned(withSeat, { added: [], named: seat }));
  const [alone] = claudeIn(planned(others, { added: [] }));
  const count = (alone?.required ?? 0) > 3 ? null : alone?.required;
  assert.equal(enough?.required, count);
});

test("a reader that does not know such seats gets no figures for Claude", () => {
  const projection = planned(withSeat);
  const read = (apart: boolean) =>
    Schema.decodeUnknownSync(ForecastView)(
      Effect.runSync(published(projection, true, apart))
    ).stages.map((stage) => stage.providers[0]);
  const [now] = read(true);
  assert.equal(now?.apart, 1);
  assert.equal(now.quality, "ready");
  for (const row of read(false)) {
    assert.equal(row?.apart, undefined);
    assert.equal(row?.required, null);
    assert.equal(row?.reason, "A Claude quota counter is missing or unknown");
  }
  const view = Schema.decodeUnknownSync(GaugeView)(
    dialOf(evidenceFor(withSeat, people))
  );
  // A reason that an older reader does not know would cost it every provider.
  const refused = {
    apart: 4,
    observedAt: 1,
    provider: "claude",
    reason: "No Claude account has a weekly limit for all models",
    state: "unavailable",
  } as const;
  assert.deepEqual(forGaugeReader({ providers: [refused] }, {}).providers, [
    {
      observedAt: 1,
      provider: "claude",
      reason: "A Claude quota counter is missing or unknown",
      state: "unavailable",
    },
  ]);
  const options = { accounts: true, bounds: true } as const;
  const [older] = forGaugeReader(view, options).providers;
  assert.deepEqual(Object.keys(older ?? {}).toSorted(), [
    "observedAt",
    "provider",
    "state",
  ]);
  const [newer] = forGaugeReader(view, { ...options, apart: true }).providers;
  assert.ok(newer && "sparePercent" in newer && newer.apart === 1);
});
