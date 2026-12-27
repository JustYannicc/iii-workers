// Codex pools with a five-hour limit, recorded as a real pool records: answers
// older than their capture, and periods that end at any second.
import assert from "node:assert/strict";

import { largeRequests } from "health-contract/forecast-view";
import { test } from "vitest";

import { bridgeReadings } from "../src/bridged-readings.ts";
import { limit, session, week } from "../src/claude-inventory.ts";
import { undatedCodex } from "../src/codex-limits.ts";
import { gaugeView } from "../src/gauge-projection.ts";
import { prepareCapacity } from "../src/prepare-capacity.ts";
import { projectCapacity } from "../src/projection.ts";
import type { Reading } from "../src/readings.ts";
import { bookedPool, capturedPool } from "./booked-pools.ts";
import type { BookedPool } from "./booked-pools.ts";
import { minute, route, sample, start } from "./claude-data.ts";
import { evidenceFor } from "./session-pools.ts";

const hour = 60 * minute;
const people = 5;
const reserve = 0.2;
const pool = {
  accounts: 4,
  booked: 0,
  busy: 0.25,
  joined: false,
  provider: "codex",
  real: 20,
  weeks: 2,
} as const satisfies BookedPool;

const figuresOf = (history: readonly Reading[]) => {
  const account = history[0]?.routes[0]?.account;
  const evidence = evidenceFor(history, people, "codex", account);
  const { request, verify } = prepareCapacity(evidence, [], false, true);
  const [stage] = projectCapacity(request, verify, "exhausted").stages;
  const [dial] = gaugeView(prepareCapacity(evidence, [], true)).providers;
  return {
    dial: dial && "sparePercent" in dial ? dial.sparePercent : dial?.state,
    least: stage?.providers[0]?.minimumAccounts,
    reason: stage?.providers[0]?.reason,
    required: stage?.providers[0]?.required,
  };
};

// What the weekly limits of all accounts lost in the heaviest calendar week. A
// week that ended is whole again before its next fall.
const heaviestWeek = (history: readonly Reading[]) => {
  const used = Array.from({ length: pool.weeks }, () => 0);
  const last = new Map<string, number>();
  for (const row of history) {
    const index = Math.floor((row.at - start) / week);
    const weeks = new Map(
      row.routes.flatMap((r) =>
        r.windows.flatMap((w) => (w.periodMs === week ? [[w.bucket, w]] : []))
      )
    );
    for (const [bucket, { remaining }] of weeks) {
      const before = last.get(bucket) ?? limit;
      last.set(bucket, remaining);
      if (index >= 0 && index < used.length) {
        const from = remaining > before ? limit : before;
        used[index] = (used[index] ?? 0) + from - remaining;
      }
    }
  }
  return Math.max(...used);
};

test.each([
  {
    // No period ends between an answer and its capture.
    name: "with answers older than their capture",
    recorded: {
      ...pool,
      ages: [26_000, 26_000],
      joined: true,
      sessionEnds: 20_000,
    },
  },
  {
    // Nobody works around a refill, so no debit falls into that minute.
    name: "with periods that end between an answer and its capture",
    recorded: {
      ...pool,
      ages: [26_000, 58_000],
      joined: true,
      pause: 10 * minute,
    },
  },
  {
    // Answers come at once and no request falls near a refill.
    name: "with limits that date themselves anew until somebody uses them",
    recorded: { ...pool, ages: [0, 1] },
  },
  {
    name: "as a real pool records it",
    recorded: { ...pool, ages: [26_000, 71_000] },
  },
] as const)("a Codex pool shows its true figures $name", ({ recorded }) => {
  const history = bookedPool(recorded);
  const used = heaviestWeek(history);
  const { dial, least: named, reason, required } = figuresOf(history);
  // Five hours are never short here, so the week alone decides. The balances are
  // whole percents, and an account's week ends once in every calendar week. So
  // two periods can each hide up to one percent more. What nobody saw at the end
  // of a period is estimated, so a point less may be left.
  const leftAfter = (units: number) =>
    Math.floor(100 - (100 * units) / (pool.accounts * limit));
  const [most, least] = [
    leftAfter(used),
    leftAfter(used + 2 * pool.accounts * (limit / 100)) - 1,
  ];
  const points = Number(dial);
  assert.ok(
    points <= most && points >= least,
    `${dial}, not ${least} to ${most}`
  );
  // Large requests could need more, so the row names the week's need alone.
  assert.equal(required, null);
  assert.equal(reason, largeRequests);
  assert.equal(named, Math.ceil(used / (limit * (1 - reserve))));
});

// A real team uses several models of one account, and they share its limits.
test.each([
  { least: undefined, limits: "the week only", plan: { weekOnly: true } },
  { least: 2, limits: "five hours and a week", plan: {} },
] as const)(
  "three models on $limits give the figures of one",
  ({ least, plan }) => {
    const recorded = { ...pool, ...plan, ages: [26_000, 71_000] } as const;
    const one = figuresOf(bookedPool(recorded));
    // Only the plan with a week alone says that four accounts are enough.
    assert.equal(one.required, least === undefined ? pool.accounts : null);
    assert.equal(one.least, least);
    // 71 % as the balances read, and two points for what whole percents can hide.
    assert.equal(one.dial, 69);
    assert.deepEqual(figuresOf(bookedPool({ ...recorded, models: 3 })), one);
  }
);

// One account through the capture's arithmetic, minute by minute.
const minuteOf = (
  at: number,
  answered: number,
  windows: readonly {
    readonly left: number;
    readonly periodMs: number;
    readonly resetAt: number;
  }[]
) =>
  sample(at, [
    {
      ...route(answered, [], "a", "one"),
      ...(windows.length === 0 && {
        healthy: false,
        unavailable: true as const,
      }),
      provider: "codex",
      windows: windows.map(({ left, periodMs, resetAt }) => ({
        bucket: `a-${periodMs}`,
        cadence: "fixed" as const,
        kind: "quota" as const,
        limit,
        observedAt: answered,
        periodMs,
        remaining: left,
        reserved: 0,
        resetAt,
        shared: false,
        unit: "basis_points" as const,
      })),
    },
  ]);

// A capture gives accounts and limits other names. Everything else has to match.
const storedIn = (history: readonly Reading[]) =>
  history.map((row) => ({
    at: row.at,
    routes: row.routes.map(({ account: _name, windows, ...r }) => ({
      ...r,
      windows: windows.map(({ bucket: _bucket, ...w }) => w),
    })),
  }));

test("the made-up pool stores what the real capture stores", async () => {
  // Over the first refill of joined five hours, with a missing minute.
  const recorded = {
    ...pool,
    ages: [26_000, 71_000],
    joined: true,
    models: 2,
  } as const;
  const first = 310;
  const captured = await capturedPool(recorded, first);
  assert.equal(captured.length, first);
  assert.ok(captured.some((row) => row.routes[0]?.windows.length === 0));
  assert.deepEqual(
    storedIn(captured),
    storedIn(bookedPool(recorded).slice(0, first))
  );
});

test("a filled minute never carries the next one", () => {
  const ends = start + 10 * hour;
  const rows = Array.from({ length: 6 }, (_, i) => {
    const at = start + i * minute;
    const left = [{ left: 9000, periodMs: week, resetAt: ends }];
    return minuteOf(at, at - 5000, i === 0 ? left : []);
  });
  const read = bridgeReadings(rows, ["codex"]).map(
    (row) => row.routes[0]?.windows.length
  );
  assert.deepEqual(read, [1, 1, 0, 0, 0, 0]);
});

const filledAfter = (gap: number) => {
  const rows = [0, gap].map((later) => {
    const at = start + later;
    const left = [{ left: 9000, periodMs: week, resetAt: start + 10 * hour }];
    return minuteOf(at, at - 5000, later === 0 ? left : []);
  });
  return bridgeReadings(rows, ["codex"])[1]?.routes[0]?.windows.length;
};

test("nothing is filled when nobody looked for a minute and a half", () => {
  const filled = [60_000, 86_000, 90_000, 180_000].map(filledAfter);
  assert.deepEqual(filled, [1, 1, 0, 0]);
});

test("the ends of two limits explain two missing minutes in a row", () => {
  const first = start + minute - 20_000;
  const second = start + 2 * minute - 20_000;
  const rows = [0, 1, 2, 3].map((i) => {
    const at = start + i * minute;
    const both = [
      { left: 5000, periodMs: session, resetAt: first },
      { left: 9000, periodMs: week, resetAt: second },
    ];
    return minuteOf(at, at - 30_000, i === 0 ? both : []);
  });
  const bridged = bridgeReadings(rows, ["codex"]).map((row) =>
    row.routes[0]?.windows.map((w) => [w.remaining, w.resetAt])
  );
  assert.deepEqual(bridged, [
    [
      [5000, first],
      [9000, second],
    ],
    [
      [limit, null],
      [9000, second],
    ],
    [
      [limit, null],
      [limit, null],
    ],
    [],
  ]);
});

test("a limit carried on keeps the time of its real answer", () => {
  const ends = start + 2 * minute + 5000;
  const [, bridged] = bridgeReadings(
    [
      minuteOf(start, start - 40_000, [
        { left: 1000, periodMs: session, resetAt: ends },
      ]),
      minuteOf(start + minute, start + minute - 5000, []),
    ],
    ["codex"]
  );
  assert.equal(bridged?.routes[0]?.windows[0]?.observedAt, start - 40_000);
});

// Whether five hours and a week start with use under each clock.
const clocksOf = (clocks: ReturnType<typeof undatedCodex>["clocks"]) =>
  new Set(clocks.map((byUse) => `${byUse(session)} ${byUse(week)}`));

test("a date that moves with the answers is none, whatever another account lacks", () => {
  const rows = Array.from({ length: 5 }, (_, i) => {
    const at = start + i * minute;
    // The third capture holds the same answer as the second.
    const answered = i === 2 ? at - minute - 1000 : at - 1000;
    const idle = minuteOf(at, answered, [
      { left: limit, periodMs: session, resetAt: answered + session },
      { left: 9000, periodMs: week, resetAt: start + 3 * hour },
    ]);
    const other = { ...route(at, [], "b", "one"), provider: "codex" };
    return sample(at, [
      ...(i === 1
        ? [{ ...other, healthy: false, unavailable: true as const }]
        : []),
      ...idle.routes,
    ]);
  });
  const { clocks, rows: undated } = undatedCodex(rows);
  // The week never waited, and before the five hours did no period had ended. So
  // both can still begin either way.
  assert.equal(clocksOf(clocks).size, 4);
  assert.deepEqual(
    undated.map((row) => row.routes.at(-1)?.windows.map((w) => w.resetAt)),
    rows.map(() => [null, start + 3 * hour])
  );
});

// The first use falls between two answers. Its date can lie anywhere between the
// last one that moved and a whole gap later.
test.each([1, 20, 59, 60, 61, 63, 64, 90, 125])(
  "the first use %i seconds after an unused limit's last answer keeps one period",
  (seconds) => {
    const answers = [0, 60_000, 186_000, 200_000, 500_000];
    const first = answers[1] ?? 0;
    const rows = answers.map((later, i) => {
      const answered = start + later;
      const from = i < 2 ? answered : start + first + seconds * 1000;
      return minuteOf(answered + 1000, answered, [
        { left: limit, periodMs: session, resetAt: from + session },
        { left: 9000, periodMs: week, resetAt: start + 3 * hour },
      ]);
    });
    const dates = undatedCodex(rows).rows.map(
      (row) => row.routes[0]?.windows[0]?.resetAt
    );
    const real = start + first + seconds * 1000 + session;
    // A whole limit may lack its date in its first minute. No other date ever
    // stands for this period.
    assert.ok(dates.every((date) => date === null || date === real));
    assert.equal(dates[0], null);
    assert.equal(dates.at(-1), real);
  }
);

test("periods that join keep their dates and prove no first use", () => {
  const rows = Array.from({ length: 700 }, (_, i) => {
    const at = start + i * minute;
    const ends = start + session * (1 + Math.floor((at - start) / session));
    return minuteOf(at, at, [
      { left: limit, periodMs: session, resetAt: ends },
      { left: 9000, periodMs: week, resetAt: start + week },
    ]);
  });
  const { clocks, rows: dated } = undatedCodex(rows);
  assert.deepEqual(
    clocksOf(clocks),
    new Set(["true true", "true false", "false true", "false false"])
  );
  assert.ok(
    // The first minute of each of the three periods, seen by up to two answers.
    dated.filter((row) => row.routes[0]?.windows[0]?.resetAt === null).length <=
      6
  );
});

const fiveOf = (rows: readonly ReturnType<typeof minuteOf>[]) =>
  undatedCodex(rows).rows.map((row) => row.routes[0]?.windows[0]?.resetAt);

// Five hours in one answer a minute, next to a week in use.
const fiveHours = (
  minutes: number,
  own: (i: number, at: number) => { left: number; resetAt: number }
) =>
  Array.from({ length: minutes }, (_, i) => {
    const at = start + i * minute;
    return minuteOf(at, at, [
      { ...own(i, at), periodMs: session },
      { left: 9000, periodMs: week, resetAt: start + 3 * week },
    ]);
  });

// Dates that jump by up to a minute from one answer to the next.
const jump = (i: number) => ((i * 37) % 61) * 1000;

test.each([
  ["to the second", () => 0],
  ["with dates that jump", jump],
] as const)(
  "a limit unused for hours never becomes one period, dated %s",
  (_name, late) => {
    const used = 600;
    const first = start + used * minute;
    const dates = fiveOf(
      fiveHours(800, (i, at) => ({
        left: i < used ? limit : limit - 100,
        resetAt: Math.min(at, first) + session + late(i),
      }))
    );
    // An answer less than two minutes before the first use may share its date.
    assert.ok(dates.slice(0, used - 2).every((date) => date === null));
    const real = dates.at(-1) ?? 0;
    assert.ok(dates.slice(used).every((date) => date === real));
    const after = real - first - session;
    assert.ok(after >= 0 && after <= minute);
  }
);

test("a period that begins while the limit still shows all of it keeps one date", () => {
  const dates = fiveOf(
    fiveHours(200, (i) => ({
      left: i < 150 ? limit : limit - 100,
      resetAt: start + session + jump(i),
    }))
  );
  assert.deepEqual(new Set(dates), new Set([start + session + minute]));
});

test("a booking on an unused limit begins no period", () => {
  const dates = fiveOf(
    fiveHours(30, (i, at) => ({
      left: i === 10 || i === 11 ? limit - 500 : limit,
      resetAt: at + session,
    }))
  );
  assert.deepEqual(new Set(dates), new Set([null]));
});
