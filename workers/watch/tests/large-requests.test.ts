// What a Codex pool with five-hour limits shows: the least its week needs, a dial
// without a number of accounts, and an alarm that names none either.
import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import { TestClock } from "effect/testing";
import { largeRequests, notVerified } from "health-contract/forecast-view";
import { forGaugeReader } from "health-contract/gauges";
import { testLayer } from "iii-effect";
import { layer as sqlClient } from "iii-effect-adapters/sql-client";
import { databaseInMemory } from "iii-effect-adapters/testing/database";
import { test } from "vitest";

import { alerts, pausedRecoveries } from "../src/alarms.ts";
import { published } from "../src/capacity-forecast.ts";
import { openCapture, withBalances } from "../src/capture-format.ts";
import { packCapture } from "../src/capture-layout.ts";
import type { LayoutCache } from "../src/capture-layout.ts";
import { limit, session, week } from "../src/claude-inventory.ts";
import { undatedCodex } from "../src/codex-limits.ts";
import { RecordedMinute } from "../src/contracts.ts";
import { gaugeView, reserveByDial } from "../src/gauge-projection.ts";
import { evaluate, initialize, openIncidents } from "../src/incidents.ts";
import { admittedPlan } from "../src/monitor-plan.ts";
import type { Evidence } from "../src/planning.ts";
import { prepareCapacity } from "../src/prepare-capacity.ts";
import {
  growthBreach,
  projectCapacity,
  refusedWork,
} from "../src/projection.ts";
import { ranks } from "../src/reading-order.ts";
import type { Reading } from "../src/readings.ts";
import { weekAlone } from "../src/week-alone.ts";
import { bookedPool } from "./booked-pools.ts";
import type { BookedPool } from "./booked-pools.ts";
import { minute, sample, start } from "./claude-data.ts";
import { codex, people } from "./codex-pools.ts";
import { evidenceFor } from "./session-pools.ts";

const hour = 60 * minute;
const day = 24 * hour;
const pool = {
  accounts: 4,
  ages: [26_000, 71_000],
  booked: 0,
  busy: 0.25,
  joined: false,
  provider: "codex",
  real: 20,
  weeks: 2,
} as const satisfies BookedPool;

const read = (evidence: Evidence) => {
  const { request, verify } = prepareCapacity(evidence, [], false, true);
  const projection = projectCapacity(request, verify, "exhausted");
  const row = (provider: string) =>
    projection.stages[0]?.providers.find((p) => p.provider === provider);
  const dials = gaugeView(prepareCapacity(evidence, [], true));
  return { dials, projection, request, row, verify };
};

// A minute in which nothing else is wrong.
const quiet = (now: number) => ({
  annualLimit: null,
  failures: new Map<string, boolean>(),
  missing: false,
  status: {
    asOf: now,
    incidents: [],
    providers: [
      {
        deficit: null,
        exhaustionAt: null,
        healthy: 1,
        nextResetAt: null,
        paid: 1,
        provider: "codex",
        state: "healthy" as const,
        unit: null,
      },
    ],
  },
});

// The alarm is checked without a request for minimums.
const warningOf = (evidence: Evidence) => {
  const { request, verify } = prepareCapacity(evidence, [], false);
  const breach = growthBreach(request, "codex", verify)?.breach === true;
  const signals = {
    ...quiet(evidence.now),
    breaches: new Set(breach ? ["codex"] : []),
    projection: projectCapacity(request, verify),
  };
  const own = alerts(signals).find((signal) => signal.kind === "reserve");
  return {
    details: own?.details,
    held: pausedRecoveries(signals).get("codex")?.has("reserve"),
  };
};

// Two accounts. Each one loses `five` of its five hours once a day, and a
// twentieth of that from its week. The second week starts two hours later, so both
// limits are seen to wait for their first use.
const mornings = (five: number): readonly Reading[] => {
  const opens = (index: number, today: number) =>
    start + index * week + today * day + (10 + 2 * index) * hour;
  return Array.from({ length: (14 * day) / minute + 5 }, (_, i) => {
    const at = start + i * minute;
    const today = Math.floor((at - start) / day);
    const from = opens(Math.floor(today / 7), today % 7);
    const used = at >= from && at < from + session;
    const period = [1, 0].find(
      (index) => at >= opens(index, 0) && at < opens(index, 0) + week
    );
    const worked =
      period === undefined
        ? 0
        : [0, 1, 2, 3, 4, 5, 6].filter((d) => at >= opens(period, d)).length;
    const ends = [
      used ? from + session : at + session,
      period === undefined ? at + week : opens(period, 0) + week,
    ] as const;
    return sample(
      at,
      ["a", "b"].map((account) =>
        codex(at, account, [used ? five : 0, (worked * five) / 20], ends)
      )
    );
  });
};

test("the row names the least the week needs, and no exact number", () => {
  const { projection, row } = read(
    evidenceFor(bookedPool(pool), people, "codex", "slot-0")
  );
  const own = row("codex");
  assert.equal(own?.reason, largeRequests);
  assert.equal(own.quality, "review");
  assert.deepEqual(
    [own.required, own.additional, own.monthlyUsd],
    [null, null, null]
  );
  assert.equal(own.minimumAccounts, 2);
  const shown = (large: boolean) =>
    Effect.runSync(published(projection, true, true, large)).stages[0]
      ?.providers[0];
  assert.equal(shown(true)?.minimumAccounts, 2);
  // A page from before the reason gets words that it knows, and no number.
  assert.equal(shown(false)?.reason, notVerified);
  assert.equal(shown(false)?.minimumAccounts, undefined);
});

test("two people get the reason without a number", () => {
  const { row } = read(evidenceFor(bookedPool(pool), 2, "codex", "slot-0"));
  assert.equal(row("codex")?.reason, largeRequests);
  assert.equal(row("codex")?.minimumAccounts, undefined);
});

const dialOf = (history: readonly Reading[]) => {
  const account = history[0]?.routes[0]?.account;
  const { dials } = read(evidenceFor(history, people, "codex", account));
  const [dial] = dials.providers;
  assert.ok(dial && "sparePercent" in dial, JSON.stringify(dial));
  assert.equal(dial.largeRequests, true);
  const [older] = forGaugeReader(dials, { bounds: true }).providers;
  assert.equal(older?.state, "unavailable");
  return dial;
};

test("the dial says that accounts are missing, never how many", () => {
  const enough = dialOf(bookedPool(pool));
  assert.deepEqual([enough.additional, enough.additionalAtZero], [0, 0]);
  const reserve = dialOf(mornings(9000));
  // A tenth is left as it reads. What whole percents hide, and what nobody saw
  // at the end of a period, can take two points more.
  assert.ok(reserve.sparePercent >= 8 && reserve.sparePercent <= 10);
  assert.deepEqual([reserve.additional, reserve.additionalAtZero], [1, 0]);
});

test("the alarm warns although the week needs fewer accounts than there are", () => {
  const history = mornings(9000);
  const evidence = evidenceFor(history, people, "codex", "a");
  assert.equal(read(evidence).row("codex")?.minimumAccounts, 1);
  const { details, held } = warningOf(evidence);
  assert.match(details ?? "", /probably running short/u);
  assert.match(details ?? "", /counts only the week/u);
  assert.doesNotMatch(details ?? "", /\d/u);
  // Once it is over, the warning may end.
  assert.equal(held, false);
  const calm = evidenceFor(mornings(3000), people, "codex", "a");
  assert.equal(warningOf(calm).details, undefined);
});

test("the alarm also warns when the week alone runs short", () => {
  // Every five hours have room, but one account can't carry the week.
  const recorded = { ...pool, accounts: 1, busy: 0.9 };
  const evidence = evidenceFor(bookedPool(recorded), people, "codex", "slot-0");
  const least = read(evidence).row("codex")?.minimumAccounts ?? 0;
  assert.ok(least > 1, `${least}`);
  assert.match(warningOf(evidence).details ?? "", /probably running short/u);
});

test("Claude keeps its exact number beside such a pool", () => {
  const own = bookedPool({
    ...pool,
    ages: [26_000, 58_000],
    provider: "claude",
  });
  const other = bookedPool(pool);
  const cache: LayoutCache = new Map();
  const minuteOf = Schema.decodeUnknownSync(RecordedMinute);
  const both = own.map((row, i) => {
    const routes = [...row.routes, ...(other[i]?.routes ?? [])];
    return openCapture(
      packCapture(minuteOf({ at: row.at, regular: true, routes })),
      ranks(routes),
      cache
    );
  });
  const alone = read(evidenceFor(own, people, "claude", "slot-0"));
  const evidence = evidenceFor(both, people, "claude", "slot-0");
  const { policy } = evidence;
  const prices = policy.prices.flatMap((price) => [
    price,
    { ...price, provider: "codex" },
  ]);
  const mixed = read({ ...evidence, policy: { ...policy, prices } });
  assert.equal(mixed.row("claude")?.quality, "ready");
  assert.equal(mixed.row("claude")?.required, alone.row("claude")?.required);
  assert.equal(mixed.row("codex")?.reason, largeRequests);
  const claude = mixed.dials.providers.find((r) => r.provider === "claude");
  assert.deepEqual(
    claude && "sparePercent" in claude && claude.sparePercent,
    alone.dials.providers[0] &&
      "sparePercent" in alone.dials.providers[0] &&
      alone.dials.providers[0].sparePercent
  );
  assert.ok(claude && !("largeRequests" in claude));
});

// Once an hour an answer shows three tenths more of the five hours than the ones
// around it, so no period can be followed.
const muddled = (history: readonly Reading[]) =>
  history.map((row, i) =>
    i % 60 === 0
      ? withBalances(row, ({ periodMs }, remaining) =>
          periodMs === session
            ? Math.min(limit, remaining + (3 * limit) / 10)
            : remaining
        )
      : row
  );

const muddledPool = (busy: number) =>
  evidenceFor(
    muddled(bookedPool({ ...pool, accounts: 1, busy, joined: true })),
    people,
    "codex",
    "slot-0"
  );

test("a pool whose readings don't fit together still warns by its week", () => {
  const heavy = muddledPool(0.9);
  assert.equal(
    read(heavy).row("codex")?.reason,
    "Quota reset boundaries are ambiguous"
  );
  assert.match(warningOf(heavy).details ?? "", /weekly limits alone/u);
  assert.equal(warningOf(muddledPool(0.2)).details, undefined);
});

test("only what the next answer confirms counts for the week alone", () => {
  const first = start + 3 * day;
  const rows = [
    [9000, first],
    // A booking that comes back, and a date a minute later.
    [8000, first],
    [8500, first + minute],
    [8500, first],
    // The last answer of the period holds a booking that nobody confirms.
    [7000, first],
    // The next period, and then the next span.
    [9500, first + week],
    [9400, first + week],
    // Confirmed right after the span began, so it can be from the one before.
    [9400, first + week],
    [9400, first + week],
    [9400, first + week],
    [9400, first + week],
    [9000, first + week],
    [9000, first + week],
  ].map(([left = 0, ends = 0], i) =>
    sample(start + i * minute, [
      codex(start + i * minute, "a", [0, limit - left], [null, ends]),
    ])
  );
  const spans = [
    { from: start - hour, to: start + 7 * minute },
    { from: start + 7 * minute, to: start + day },
  ];
  // 500 of each period in the first span, 400 in the second. Rounding can have
  // added one percent to each of the three.
  assert.deepEqual(weekAlone(rows, spans), [800, 300]);
});

// One answer a minute, or so many minutes later: the whole percents of a week.
const weekOf = (
  answers: readonly (readonly [number, number | null, number?])[]
) =>
  weekAlone(
    answers.map(([percent, ends, at = 0], i) => {
      const time = start + (i + at) * minute;
      return sample(time, [codex(time, "a", [0, percent * 100], [null, ends])]);
    }),
    [{ from: start - day, to: start + week }]
  )[0];

test("a week with a reset inside never counts more than was used", () => {
  const ends = start + 3 * day;
  // 10.49 to 40.5 percent, and 49.5 after the reset, rounded to the nearest.
  const used = 3001 + 4950;
  const counted = weekOf([
    [10, ends],
    [41, ends],
    [41, ends],
    [50, ends + week],
    [50, ends + week],
    [50, ends + week],
  ]);
  assert.ok(counted !== undefined && counted <= used, `${counted}`);
  assert.ok(counted > used - 200, `${counted}`);
});

test("what an account lost while nobody read it is not the pool's use", () => {
  const ends = start + 6 * day;
  const away = 5 * hour;
  const back = away / minute;
  for (const next of [ends, ends + day]) {
    assert.equal(
      weekOf([
        [10, ends],
        [10, ends],
        [90, next, back],
        [90, next, back],
        [92, next, back],
        [92, next, back],
      ]),
      100
    );
  }
});

test("a limit that waits for its first use is read, not away", () => {
  const ends = start + 6 * day;
  const waits = Array.from({ length: 10 }, () => [0, null] as const);
  assert.equal(weekOf([...waits, [9, ends], [9, ends]]), 800);
});

const refusedOnce = (evidence: Evidence): Evidence => ({
  ...evidence,
  counters: evidence.counters.map((row, i) =>
    i === 0 ? { ...row, blocked: 1, provider: "codex" } : row
  ),
});

test("a refused request leaves the least the week needs", () => {
  const evidence = evidenceFor(bookedPool(pool), people, "codex", "slot-0");
  const own = read(refusedOnce(evidence)).row("codex");
  assert.equal(own?.reason, refusedWork);
  assert.equal(own.minimumAccounts, 2);
});

test("a team that was two people in these weeks gets no number", () => {
  const evidence = evidenceFor(bookedPool(pool), people, "codex", "slot-0");
  const grown = start + 3 * day;
  const team = "team";
  const small: Evidence = {
    ...evidence,
    roster: {
      ...evidence.roster,
      intervals: [
        { enrolled: 2, from: start - minute, team, to: grown },
        { enrolled: people, from: grown, team, to: null },
      ],
    },
  };
  for (const each of [small, refusedOnce(small)]) {
    const own = read(each).row("codex");
    assert.ok(own);
    assert.equal(own.minimumAccounts, undefined);
  }
  assert.equal(read(small).row("codex")?.reason, largeRequests);
});

test("one week is not enough to warn by", () => {
  const recorded = { ...pool, accounts: 1, busy: 0.9, weeks: 1 };
  const evidence = evidenceFor(bookedPool(recorded), people, "codex", "slot-0");
  assert.equal(read(evidence).row("codex")?.quality, "learning");
  assert.equal(warningOf(evidence).details, undefined);
});

test("an unused limit that a booking lowers begins its period whole", () => {
  const ends = start + 4 * minute + session;
  const rows = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => {
    const at = start + i * minute;
    // A booking shortly before the first use.
    const used = [0, 0, 1000, 0, 200, 200, 200, 200][i] ?? 0;
    return sample(at, [
      codex(at, "a", [used, 500], [i < 4 ? at + session : ends, start + week]),
    ]);
  });
  const left = undatedCodex(rows).rows.map((row) => {
    const [five] = row.routes[0]?.windows ?? [];
    return [five?.remaining, five?.resetAt === null];
  });
  assert.deepEqual(left.slice(0, 3), [
    [limit, true],
    [limit, true],
    [limit, true],
  ]);
  assert.deepEqual(left.at(-1), [limit - 200, false]);
  // The balance never rises within the period.
  for (const [i, [balance = 0]] of left.entries()) {
    assert.ok(Number(balance) >= Number(left[i + 1]?.[0] ?? 0), `${i}`);
  }
});

test("a limit in use keeps its balance, whatever its first answer is dated", () => {
  // Used from the first answer on, and the date stays while the answers go on.
  const rows = [0, 1, 2, 3, 4, 5].map((i) => {
    const at = start + i * minute;
    return sample(at, [
      codex(at, "a", [300 + i * 100, 500], [start + session, start + week]),
    ]);
  });
  assert.deepEqual(
    undatedCodex(rows).rows.map((row) => row.routes[0]?.windows[0]?.remaining),
    rows.map((_row, i) => limit - 300 - i * 100)
  );
});

test("a pool whose week is right at the edge warns all day or not at all", () => {
  // One account whose weeks follow the calendar, and half a day after the second.
  const all = bookedPool({
    ...pool,
    accounts: 1,
    booked: 30,
    busy: 0.62,
    joined: true,
    weeks: 3,
  });
  const opens = all.findIndex((row) => row.at >= start + 2 * week);
  const used = all.slice(0, opens).map((row) => {
    const left = row.routes[0]?.windows.find((w) => w.periodMs === week);
    return limit - (left?.remaining ?? limit);
  });
  const most = Math.max(...used);
  const warns = (kept: number, hours: number) => {
    const known = all.slice(0, opens + 1 + hours * 60);
    const evidence = evidenceFor(known, people, "codex", "slot-0");
    const reserve = (limit - most + kept) / limit;
    const policy = { ...evidence.policy, reserve };
    return warningOf({ ...evidence, policy }).details !== undefined;
  };
  // Only closed weeks count, and those don't change while the next one runs.
  const answers = [-1500, -300, -200, -100, 0, 100, 200, 500].map((kept) => {
    const seen = new Set([0, 1, 5, 12].map((hours) => warns(kept, hours)));
    assert.equal(seen.size, 1, `${kept}`);
    return seen.has(true);
  });
  // The edge lies between two of them.
  assert.deepEqual([answers.at(0), answers.at(-1)], [false, true]);
  assert.ok(answers.lastIndexOf(false) < answers.indexOf(true));
});

test("a dial below the reserve warns after a quarter of an hour, and ends clearly above it", async () => {
  const evidence = evidenceFor(mornings(3000), people, "codex", "a");
  const { request, verify } = prepareCapacity(evidence, [], false);
  const projection = projectCapacity(request, verify);
  const signalsFor = (below: boolean) =>
    alerts({
      ...quiet(evidence.now),
      belowReserve: below ? ["codex"] : [],
      breaches: new Set(),
      projection,
    }).filter((signal) => signal.kind === "reserve");
  const [signal] = signalsFor(true);
  assert.match(signal?.details ?? "", /probably running short/u);
  // By turns below the reserve and just above it, then below it for longer, just
  // above it for hours, and clearly above it.
  const looks = [
    ...Array.from({ length: 20 }, (_, i) => (i % 5 === 0 ? "near" : "below")),
    "near",
    ...Array.from({ length: 15 }, () => "below"),
    ...Array.from({ length: 120 }, () => "near"),
    ...Array.from({ length: 3 }, () => "clear"),
  ];
  const db = databaseInMemory();
  const live = sqlClient().pipe(
    Layer.provide(
      db.layer.pipe(Layer.provideMerge(testLayer({ name: "watch" })))
    )
  );
  const open = await Effect.runPromise(
    Effect.gen(function* watch() {
      yield* initialize;
      const seen: number[] = [];
      for (const [i, look] of looks.entries()) {
        const at = start + i * minute;
        yield* evaluate({
          at,
          nearReserve: look === "clear" ? [] : ["codex"],
          observedProviders: ["codex"],
          signals: signalsFor(look === "below"),
        });
        const incidents = yield* openIncidents;
        seen.push(incidents.length);
      }
      return seen;
    }).pipe(Effect.provide(live))
  );
  // It opens once, at the fifteenth look in a row, and closes once.
  assert.equal(open.indexOf(1), 21 + 15 - 1);
  assert.equal(open.lastIndexOf(1), looks.length - 2);
  assert.ok(open.slice(35, -1).every((count) => count === 1));
});

const sourceOf = (history: readonly Reading[]) => {
  const account = history[0]?.routes[0]?.account;
  const { request, verify } = prepareCapacity(
    evidenceFor(history, people, "codex", account),
    [],
    false
  );
  const [source] = request.providers;
  assert.ok(source);
  return { ...reserveByDial(request, source, verify), source };
};

test("only a pool that shows how its periods begin warns by its dial", () => {
  const known = sourceOf(mornings(9000));
  assert.deepEqual(
    [known.source.periodsKnown, known.below, known.near],
    [true, true, true]
  );
  // Periods that always follow each other never show it.
  const open = sourceOf(
    bookedPool({ ...pool, accounts: 1, busy: 0.9, joined: true })
  );
  assert.deepEqual(
    [open.source.periodsKnown, open.below, open.near],
    [undefined, false, false]
  );
  const calm = sourceOf(mornings(3000));
  assert.deepEqual([calm.below, calm.near], [false, false]);
});

test("a plan that names only the least is still a measured plan", async () => {
  // Otherwise nobody would hear that planning takes too long for such a pool.
  const evidence = evidenceFor(bookedPool(pool), people, "codex", "slot-0");
  const { request, verify } = prepareCapacity(evidence, [], false);
  const projection = projectCapacity(request, verify);
  const { asOf } = projection;
  assert.ok(asOf !== null);
  const measured: boolean[] = [];
  await Effect.runPromise(
    Effect.gen(function* measure() {
      yield* TestClock.setTime(asOf);
      yield* admittedPlan(
        Effect.succeed({ breaches: new Set(), overBudget: false, projection }),
        { capture: asOf, through: asOf },
        "5 seconds",
        ({ ready }) => {
          measured.push(ready);
        }
      );
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.deepEqual(measured, [true]);
});
