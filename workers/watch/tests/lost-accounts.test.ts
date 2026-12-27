// An account that is signed out or held does no work until it is back. The
// forecast has to say what it says for a pool where it stayed, unused.
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";

import { Effect, Schema } from "effect";
import { forGaugeReader } from "health-contract/gauges";
import { test } from "vitest";

import { bridgeReadings } from "../src/bridged-readings.ts";
import { published } from "../src/capacity-forecast.ts";
import { openCapture, recapture } from "../src/capture-format.ts";
import { packCapture } from "../src/capture-layout.ts";
import type { LayoutCache } from "../src/capture-layout.ts";
import { session, week } from "../src/claude-inventory.ts";
import { RecordedMinute } from "../src/contracts.ts";
import { freshGauges, gaugeView } from "../src/gauge-projection.ts";
import { gaugePlan, reuseGauges } from "../src/gauge-reuse.ts";
import { restoreLost } from "../src/lost-accounts.ts";
import { valuesAt } from "../src/lost-balance.ts";
import type { Evidence } from "../src/planning.ts";
import { prepareCapacity } from "../src/prepare-capacity.ts";
import { projectCapacity } from "../src/projection.ts";
import type { Reading, RouteReading } from "../src/readings.ts";
import {
  minute,
  route as routeAt,
  sample as sampleAt,
  start,
} from "./claude-data.ts";
import { evidenceFor, readPool } from "./session-pools.ts";
import type { Pool } from "./session-pools.ts";

const minutes = week / minute;
const forecastOf = (evidence: Evidence, followLost = true) => {
  const { request, verify } = prepareCapacity(
    evidence,
    [],
    false,
    true,
    followLost
  );
  const [stage] = projectCapacity(request, verify, "exhausted").stages;
  const [row] = stage?.providers ?? [];
  assert.ok(row);
  return row;
};
const evidenceOf = (pool: Pool) =>
  evidenceFor(readPool(pool).history, pool.people);
const base = { accounts: 4, people: 5, rate: () => 3, weeks: 2 } as const;
const never = Infinity;
// The first account that is out in these tests, and its week.
const weekUsed = (row: Reading | undefined) => {
  const w = row?.routes[1]?.windows[1];
  return w?.limit === null || w === undefined ? 0 : w.limit - w.remaining;
};

test.each([
  ["since this week", [2 * minutes + 5, never]],
  ["since the middle of last week", [1.5 * minutes, never]],
  ["for twenty minutes", [0.4 * minutes, 0.4 * minutes + 20]],
  ["for two days", [1.2 * minutes, 1.2 * minutes + 2880]],
  ["over the end of a week", [0.9 * minutes, 1.1 * minutes]],
] as const)("an account out %s keeps the exact count", (_name, [from, to]) => {
  for (const seed of [1, 2]) {
    const pool: Pool = {
      ...base,
      out: (account) => (account === 1 ? [[from, to]] : []),
      seed,
    };
    const lost = forecastOf(evidenceOf(pool));
    const twin = forecastOf(evidenceOf({ ...pool, idle: true }));
    assert.equal(lost.quality, "ready");
    assert.equal(lost.required, twin.required);
    assert.equal(lost.additional, twin.additional);
    // The page says how many of them work now.
    assert.deepEqual([lost.healthy, lost.paid], [to === never ? 3 : 4, 4]);
  }
});

test("several accounts out at different times keep their own balances", () => {
  // The later one stands first in the pool.
  const starts = [undefined, 1.6 * minutes, undefined, 1.5 * minutes];
  const pool: Pool = {
    ...base,
    out: (account) => {
      const from = starts[account];
      return from === undefined ? [] : [[from, from + 1440]];
    },
    rate: (_week, account) => 1 + (account % 3),
  };
  const { history } = readPool(pool);
  const before = (account: number) =>
    history[Math.ceil(starts[account] ?? 0) - 1]?.routes[account]?.windows[1];
  const row = restoreLost(history).history[Math.ceil(1.6 * minutes) + 10];
  for (const account of [1, 3]) {
    const own = row?.routes[account]?.windows[1];
    assert.equal(own?.bucket, before(account)?.bucket);
    assert.equal(own?.resetAt, before(account)?.resetAt);
    const used = (before(account)?.remaining ?? 0) - (own?.remaining ?? 0);
    assert.ok(used >= 0 && used < 50, `${account}: ${used}`);
  }
  const twin = forecastOf(evidenceOf({ ...pool, idle: true }));
  assert.equal(forecastOf(evidenceOf(pool)).required, twin.required);
});

test("the time nobody saw before a loss counts at the pool's heaviest rate", () => {
  const from = 1.5 * minutes;
  const { history } = readPool({
    ...base,
    out: (account) => (account === 1 ? [[from, never]] : []),
    // The lost account itself did nothing. Work can just have come to it.
    rate: (_week, account) => (account === 1 ? 0 : 3),
  });
  const { doubts, history: rows } = restoreLost(history);
  // The last three minutes count as unseen too.
  assert.equal(weekUsed(rows[from - 5]), 0);
  assert.ok(weekUsed(rows[from]) >= 3);
  // Nothing more while it is out.
  assert.equal(weekUsed(rows[from + 1000]), weekUsed(rows[from]));
  assert.equal(doubts[0]?.used, weekUsed(rows[from]));
  const measured = restoreLost(history, { estimated: false });
  assert.equal(weekUsed(measured.history[from]), 0);
  assert.deepEqual(measured.doubts, []);
});

// Week one ends just below week two, so an estimate can lift it above.
const rising = [
  [1, 3, 1, 1],
  [1, 0, 1, 2],
  [2, 0, 2, 2],
  [2, 0, 3, 3],
];
const needAt20 = (seed: number, from: number, idle: boolean) => {
  const evidence = evidenceOf({
    accounts: 4,
    idle,
    out: (account) => (account === 1 ? [[from, never]] : []),
    people: 5,
    rate: (number, account) =>
      rising[Math.max(0, Math.min(3, number))]?.[account] ?? 0,
    seed,
  });
  const { request, verify } = prepareCapacity(evidence, [15], false, true);
  const { stages } = projectCapacity(request, verify, "exhausted");
  return stages.map((stage) => stage.providers[0]?.required);
};

test("an estimate that lifts one week over the next does not hide growth", () => {
  assert.deepEqual(needAt20(1, 3513, false), [4, 15]);
  assert.deepEqual(needAt20(1, 3513, true), [4, 15]);
});

// Both need 12 accounts for 20 people. A twin whose unused week still has a
// reset time needs 13: routing prefers an account that refills soon, and that
// places the work differently. Claude gives no such time, so 12 is right.
test.each([
  [2, 3834],
  [3, 3831],
])(
  "12 accounts are enough in pool %i, as an unused week has no reset time",
  (seed, from) => {
    assert.deepEqual(needAt20(seed, from, false), [4, 12]);
    assert.deepEqual(needAt20(seed, from, true), [4, 12]);
  }
);

// The last readings of the first account before a minute, changed.
const changed = (
  history: readonly Reading[],
  [from, to]: readonly [from: number, to: number],
  change: (route: RouteReading) => RouteReading
) => {
  const cache: LayoutCache = new Map();
  return history.map((row, i) => {
    if (i < from || i >= to) {
      return row;
    }
    const routes = row.routes.map((r) =>
      r.account === "account-0" && r.windows.length > 0 ? change(r) : r
    );
    return routes.some((r, at) => r !== row.routes[at])
      ? recapture(row, routes, cache)
      : row;
  });
};
const undated = (route: RouteReading): RouteReading => ({
  ...route,
  windows: route.windows.map((w, i) => (i === 0 ? { ...w, resetAt: null } : w)),
});

test.each([
  [2, never],
  [5, never],
  [2, 90],
  [5, 90],
])(
  "for %i people, away for %d minutes, nothing shows that somebody had just started",
  (people, away) => {
    const from = minutes + 1000;
    const at = start - minute + 1000 + from * minute;
    const historyOf = (opens: number) =>
      readPool({
        ...base,
        opens,
        out: (account) => (account === 0 ? [[from, from + away]] : []),
        people,
        rate: () => 1,
      }).history;
    const pageOf = (history: readonly Reading[]) => {
      const evidence = evidenceFor(history, people, "claude", "account-1");
      const { request, verify } = prepareCapacity(evidence, [3], false, true);
      return Effect.runSync(
        Effect.all([
          published(projectCapacity(request, verify, "exhausted"), true),
          Effect.succeed(gaugeView(prepareCapacity(evidence, [], true))),
        ])
      );
    };
    // The next start would be long after the loss.
    const quiet = pageOf(historyOf(at + 400 * minute));
    const seen = historyOf(at - 95_000);
    // Somebody has used the account in its last reading.
    const [last] = seen[from - 1]?.routes[0]?.windows ?? [];
    assert.ok(last && last.remaining < 10_000);
    for (const history of [
      historyOf(at - 10_000),
      seen,
      changed(seen, [from - 5, from], undated),
    ]) {
      assert.deepEqual(pageOf(history), quiet);
    }
  }
);

// The first accounts are lost while they have no session.
const lostIdle = (count: number, idle = false, from = 10_245): Pool => ({
  accounts: 4,
  idle,
  out: (account) => (account < count ? [[from, never]] : []),
  people: 5,
  rate: (_week, account) => 2 + ((account + 1) % 2),
  sessionCost: 8,
  weeks: 2,
});
const needAt10 = (
  history: readonly Reading[],
  { follow = true, late = false } = {}
) => {
  const { request, verify } = prepareCapacity(
    evidenceFor(history, 5),
    [5],
    false,
    true,
    follow,
    () => late
  );
  const { stages } = projectCapacity(request, verify, "exhausted");
  return stages.map((stage) => stage.providers[0]);
};
const requiredIn = (rows: ReturnType<typeof needAt10>) =>
  rows.map((row) => row?.required);

test("a count is enough whether or not somebody had just begun", () => {
  const { history } = readPool(lostIdle(1));
  const alone = (begun: boolean) =>
    needAt10(restoreLost(history, { begun }).history, { follow: false });
  // Routing prefers an account whose session runs, so this plan alone is low.
  assert.deepEqual(requiredIn(alone(true)), [4, 17]);
  assert.deepEqual(requiredIn(alone(false)), [4, 18]);
  assert.deepEqual(requiredIn(needAt10(history)), [4, 18]);
  const twin = readPool(lostIdle(1, true)).history;
  assert.deepEqual(requiredIn(needAt10(twin)), [4, 18]);
});

// The first two accounts have no session.
const unused = (row: Reading | undefined) =>
  row?.routes.slice(0, 2).every((r) => r.windows[0]?.resetAt === null) === true;

test("several such accounts all had begun, or none had: no mixture is planned", () => {
  // Two accounts have four combinations. Only two are compared, on purpose:
  // each further account would double the time of every forecast.
  const full = readPool(lostIdle(0)).history;
  const from = full.findIndex(
    (row, i) => i > minutes && unused(row) && unused(full[i - 5])
  );
  const { history } = readPool(lostIdle(2, false, from));
  const used = (begun: boolean) =>
    restoreLost(history, { begun })
      .history[from + 5]?.routes.slice(0, 2)
      .map((route) => route.windows[0]?.resetAt !== null);
  assert.deepEqual(used(true), [true, true]);
  assert.deepEqual(used(false), [false, false]);
});

test("without the time for both plans there is no count, only the reason", () => {
  const { history } = readPool(lostIdle(1));
  for (const row of needAt10(history, { late: true })) {
    assert.equal(row?.required, null);
    assert.equal(row?.minimumAccounts, undefined);
    assert.equal(
      row?.reason,
      "Not enough time to plan while an account is signed out"
    );
  }
  // A pool that is planned once keeps the ordinary deadline.
  const twin = readPool(lostIdle(1, true)).history;
  assert.deepEqual(requiredIn(needAt10(twin, { late: true })), [4, 18]);
});

test("a start just before a loss costs no count when the account comes back", () => {
  // Its return within the same five hours shows when the session began.
  const from = 10_245;
  const { history } = readPool({
    ...lostIdle(1),
    out: (account) => (account === 0 ? [[from, from + 90]] : []),
  });
  assert.equal(history[from - 1]?.routes[0]?.windows[0]?.resetAt, null);
  for (const late of [20_000, 80_000, 140_000]) {
    const opened = (history[from]?.at ?? 0) - late;
    const until = opened + session;
    const started = changed(history, [from - 3, from + 700], (route) => {
      const [first, ...weekly] = route.windows;
      if (!first || first.observedAt < opened) {
        return route;
      }
      // An answer is half a minute old in its reading.
      if (first.observedAt < until - minute / 2) {
        const running = { ...first, remaining: 9000, resetAt: until };
        return { ...route, windows: [running, ...weekly] };
      }
      // Whatever began meanwhile in the made-up pool did not.
      const other = first.resetAt !== null && first.resetAt - session < until;
      const idle = { ...first, remaining: 10_000, resetAt: null };
      return other ? { ...route, windows: [idle, ...weekly] } : route;
    });
    const rows = needAt10(started);
    assert.deepEqual(
      rows.map((row) => row?.reason),
      [null, null]
    );
    // No reading shows a session before it began.
    for (const row of restoreLost(started).history.slice(from - 5, from + 5)) {
      const [w] = row.routes[0]?.windows ?? [];
      assert.ok(w && (w.resetAt ?? 0) - w.observedAt <= session + minute);
    }
  }
});

test("a start in the last three minutes gives every plan the same readings", () => {
  // So both plans are the same, and so is the time they take.
  const from = 10_245;
  const { history } = readPool(lostIdle(1));
  const started = changed(history, [from - 2, from], (route) => ({
    ...route,
    windows: route.windows.map((w, i) =>
      i === 0
        ? { ...w, remaining: w.remaining - 24, resetAt: w.observedAt + session }
        : { ...w, remaining: w.remaining - 3 }
    ),
  }));
  assert.notDeepEqual(started[from - 1]?.routes, history[from - 1]?.routes);
  const planned = (rows: readonly Reading[], begun: boolean) =>
    restoreLost(rows, { begun })
      .history.slice(from - 10, from + 400)
      .map((row) => row.routes);
  for (const begun of [true, false]) {
    assert.deepEqual(planned(started, begun), planned(history, begun));
  }
});

// The first account was never used, but for a start just before it was lost.
const lostAt = 10_245;
const neverUsed = (away: number, accounts = 1): Pool => ({
  accounts: 4,
  extra: 60,
  out: (account) => (account < accounts ? [[lostAt, lostAt + away]] : []),
  people: 5,
  rate: (_week, account) => 1 + (account % 2),
  sessionCost: 2,
  unused: 0,
  weeks: 2,
});
const startedIn = (
  history: readonly Reading[],
  { before = Infinity, dateLate = 0, used = 2 }
) => {
  const opened = (history[lostAt]?.at ?? 0) - before;
  return changed(history, [lostAt - 65, history.length], (route) =>
    route.windows.some((w) => w.observedAt >= opened)
      ? {
          ...route,
          windows: route.windows.map((w, i) => {
            const end = opened + (i === 0 ? session : week);
            const spent = used * (i === 0 ? 8 : 1);
            // An answer is half a minute old in its reading.
            return w.observedAt < end - Math.max(0, minute / 2 - dateLate)
              ? { ...w, remaining: 10_000 - spent, resetAt: end + dateLate }
              : w;
          }),
        }
      : route
  );
};
const forecastFor = (history: readonly Reading[], late = false) =>
  needAt10(history, { late }).map((row) => [
    row?.quality,
    row?.required,
    row?.reason,
  ]);
const started = { before: 95_000 };

test.each([
  // The date of a session can lie up to a minute late.
  { away: 90, before: 5000, dateLate: 40_000 },
  { away: 90, before: 20_000, dateLate: 59_000 },
  // It is back just when the assumed session would have ended.
  { away: 297, before: 95_000, dateLate: 0 },
  { away: 299, before: 170_000, dateLate: 0 },
  // The weekly limit had never been used either.
  { away: 2880, before: 5000, dateLate: 40_000 },
])(
  "back after $away minutes, a start $before ms before the loss costs no count and shows nothing new",
  ({ away, before, dateLate }) => {
    const { history } = readPool(neverUsed(away));
    const quiet = startedIn(history, {});
    const beginning = startedIn(history, { before, dateLate });
    assert.equal(quiet[lostAt - 1]?.routes[0]?.windows[0]?.resetAt, null);
    const counts = forecastFor(beginning);
    assert.ok(counts.every(([quality]) => quality === "ready"));
    // Once it is back, everybody sees its session. The planner then counts as
    // it does for an account that was never lost.
    const stayed = readPool({ ...neverUsed(away), out: () => [] }).history;
    const usual = [quiet, startedIn(stayed, { before, dateLate })];
    assert.ok(
      usual.some((rows) => isDeepStrictEqual(forecastFor(rows), counts)),
      JSON.stringify(counts)
    );
    const evidence = evidenceFor(beginning, 5, "claude", "account-1");
    const [dial] = gaugeView(prepareCapacity(evidence, [], true)).providers;
    assert.ok(dial && "sparePercent" in dial, JSON.stringify(dial));
  }
);

test("running out of time does not tell whether somebody had started", () => {
  const { history } = readPool(neverUsed(never));
  const quiet = forecastFor(startedIn(history, {}), true);
  assert.match(`${quiet[0]?.[2]}`, /Not enough time/u);
  for (const before of [95_000, 170_000, 230_000, 3_600_000]) {
    assert.deepEqual(forecastFor(startedIn(history, { before }), true), quiet);
  }
});

test("no minimum shows the use of the last minutes", () => {
  const { history } = readPool(neverUsed(never));
  const [quiet, used] = [{}, { ...started, used: 100 }].map(
    (beginning) =>
      restoreLost(startedIn(history, beginning), { estimated: false }).history
  );
  assert.deepEqual(
    used?.slice(lostAt - 10).map((row) => row.routes),
    quiet?.slice(lostAt - 10).map((row) => row.routes)
  );
});

test("a later loss does not show the last minutes of an earlier one", () => {
  const { history } = readPool({
    ...neverUsed(never),
    out: (account) => {
      const from = [lostAt, lostAt + 60][account];
      return from === undefined ? [] : [[from, never]];
    },
  });
  const [quiet, used] = [{}, { ...started, used: 40 }].map((beginning) =>
    restoreLost(startedIn(history, beginning)).doubts.map((doubt) => doubt.used)
  );
  assert.equal(quiet?.length, 2);
  // Only the account's own use can count for it, never for the other one.
  assert.equal(used?.[1], quiet?.[1]);
});

test("a refusal in its last minute costs no count and does not show", () => {
  const from = 2 * minutes + 5;
  const pool: Pool = {
    ...base,
    out: (account) => (account === 0 ? [[from, never]] : []),
  };
  const { history } = readPool(pool);
  const cooling = changed(history, [from - 1, from], (route) => ({
    ...route,
    healthy: false,
  }));
  assert.deepEqual(
    forecastOf(evidenceFor(cooling, 5)),
    forecastOf(evidenceFor(history, 5))
  );
});

test("a model that leaves while an account is out breaks nothing else", () => {
  const { history } = readPool({
    ...base,
    out: (account) => (account < 2 ? [[2 * minutes - 15, never]] : []),
  });
  const cache: LayoutCache = new Map();
  const rows = history.slice(-60).map((row, i) => {
    const routes = row.routes.flatMap((r) =>
      r.account === "account-0" && i > 50
        ? [r]
        : [r, { ...r, model: "claude-sonnet-5-6" }]
    );
    const sample = { at: row.at, regular: true, routes };
    return openCapture(
      packCapture(Schema.decodeUnknownSync(RecordedMinute)(sample)),
      routes.map((r) => Number(r.account.slice(-1))),
      cache
    );
  });
  const restored = restoreLost(rows).history;
  assert.equal(restored[50]?.routes[0]?.windows.length, 3);
  // Its limits no longer fit, so it stays as it is. The other one is filled in.
  const [first, , second] = [0, 1, 2].map((at) => restored[51]?.routes[at]);
  const ofFirst = restored[51]?.routes.filter((r) => r.account === "account-0");
  assert.deepEqual(
    ofFirst?.map((r) => [r.connected, r.windows.length]),
    [[false, 0]]
  );
  assert.equal(first?.account, "account-0");
  assert.equal(second?.account, "account-1");
  assert.equal(second?.windows.length, 3);
});

test("a minimum rests on measured use alone", () => {
  const pool: Pool = {
    ...base,
    out: (account) => (account === 1 ? [[1.5 * minutes, never]] : []),
    weeks: 3,
  };
  const evidence = evidenceOf(pool);
  const { request, verify } = prepareCapacity(evidence, [40], false, true);
  const measured = {
    ...evidence,
    history: restoreLost(evidence.history, { estimated: false }).history,
  };
  const plain = prepareCapacity(measured, [40], false, true);
  const minimum = (r: typeof request, v: typeof verify) =>
    projectCapacity(r, v, "only").stages.map(
      (stage) => stage.providers[0]?.minimumAccounts
    );
  const least = minimum(request, verify);
  assert.ok(least[1] !== undefined);
  assert.ok(least[1] <= (minimum(plain.request, plain.verify)[1] ?? 0));
});

// At these sizes a few hundred points more in one session need an account more.
const minimaAt22 = (pool: Pool) => {
  const evidence = evidenceOf(pool);
  const { request, verify } = prepareCapacity(
    evidence,
    [17, 4, 9],
    false,
    true
  );
  const { stages } = projectCapacity(request, verify, "exhausted");
  return stages.slice(1).map((stage) => stage.providers[0]?.minimumAccounts);
};

test("a minimum holds no estimate for a five-hour limit either", () => {
  // Lost in the last minutes of a full session, and back within the same limit
  // week, so its weekly use is certain.
  const from = 10_676;
  const pool: Pool = {
    accounts: 3,
    out: (account) => (account === 0 ? [[from, from + 1440]] : []),
    people: 5,
    rate: (_week, account) => (account === 0 ? 1 : 0),
    seed: 3,
    sessionCost: 90,
    // So there is only a minimum.
    unread: (i, account) => account === 1 && i >= 14_500 && i < 14_510,
    weeks: 2,
  };
  assert.deepEqual(minimaAt22(pool), minimaAt22({ ...pool, idle: true }));
});

// Unread when it refills between the answer and the capture.
const spent = (row: Reading | undefined) => {
  const w = row?.routes[0]?.windows[0];
  return w && (w.limit ?? 0) - w.remaining;
};

// A session of the first account ends in minute 11,002.
test.each([1, 2, 3])(
  "a five-hour refill %i minutes before the loss costs no use and no count",
  (after) => {
    const from = 11_002 + after;
    const pool: Pool = {
      ...base,
      out: (account) => (account === 0 ? [[from, never]] : []),
      seed: 3,
    };
    const rows = bridgeReadings(readPool(pool).history);
    const usedIn = (own: readonly Reading[]) => {
      let sum = 0;
      let last = spent(own[from - 11]) ?? 0;
      for (const row of own.slice(from - 10, from + 5)) {
        const now = spent(row) ?? last;
        sum += now < last ? now : now - last;
        last = now;
      }
      return sum;
    };
    assert.ok(usedIn(restoreLost(rows).history) >= usedIn(rows));
    const lost = forecastOf(evidenceOf(pool));
    // Two pools without a loss, since the idle one has no count of its own
    // when its use ends three minutes into the week.
    const idle = forecastOf(evidenceOf({ ...pool, idle: true }));
    const full = forecastOf(evidenceOf({ ...pool, out: () => [] }));
    assert.equal(lost.quality, "ready");
    assert.equal(lost.required, idle.required ?? full.required);
  }
);

// Its week refills, and the account is lost before anybody can say from when
// the new one counts. That holds whether or not it was used again.
test.each([1, 2, 3])(
  "a Claude account lost %i minutes after its week refilled gives only a minimum",
  (after) => {
    const from = 2 * minutes + after;
    const pool: Pool = {
      ...base,
      out: (account) => (account === 0 ? [[from, never]] : []),
      seed: 3,
      weeks: 4,
    };
    const { history } = readPool(pool);
    const used = changed(history, [from - 1, from], (own) => ({
      ...own,
      windows: own.windows.map((w, i) =>
        i > 0 && w.observedAt >= start + 2 * week
          ? { ...w, remaining: 9900, resetAt: w.observedAt + week }
          : w
      ),
    }));
    const [plain, again, full] = [
      history,
      used,
      readPool({ ...pool, out: () => [] }).history,
    ].map((rows) => forecastOf(evidenceFor(rows, 5, "claude", "account-1")));
    assert.equal(plain?.required, null);
    const least = plain.minimumAccounts ?? 0;
    assert.ok(least > 0 && least <= (full?.required ?? 0), `${least}`);
    assert.deepEqual(again, plain);
    // Nor do the readings behind it tell, should the plan's week end just then.
    const [quiet, begun] = [history, used].map((rows) =>
      restoreLost(bridgeReadings(rows))
        .history.slice(from - 8, from + 2)
        .map((row) => row.routes)
    );
    assert.deepEqual(begun, quiet);
  }
);

test("a week that refilled while the account was unread gives only a minimum too", () => {
  const from = 2 * minutes + 1;
  const pool: Pool = {
    ...base,
    out: (account) => (account === 0 ? [[from, never]] : []),
    seed: 3,
    unread: (i, account) => account === 0 && i >= from - 3 && i < from,
    weeks: 4,
  };
  const { history } = readPool(pool);
  const lost = forecastOf(evidenceFor(history, 5, "claude", "account-1"));
  assert.equal(lost.required, null);
  assert.ok((lost.minimumAccounts ?? 0) > 0);
});

test("all of the estimate shows in the last reading before a refill", () => {
  const refill = start + session;
  const values = valuesAt(
    {
      ends: refill + minute,
      limit: 10_000,
      observedAt: refill - 5 * minute,
      opened: refill - 5 * minute,
      periodMs: undefined,
      remaining: 9000,
      resetAt: refill,
      unseen: 600,
    },
    refill - 1.4 * minute,
    refill - 1.8 * minute
  );
  assert.deepEqual(values.slice(1), [8400, 0, refill]);
});

test("a start just before unread minutes and the loss does not show", () => {
  const from = minutes + 2000;
  const { history } = readPool({
    ...base,
    out: (account) => (account === 0 ? [[from, never]] : []),
    seed: 3,
    unread: (i, account) => account === 0 && i >= from - 3 && i < from,
  });
  const used = changed(history, [from - 4, from - 3], (own) => ({
    ...own,
    windows: own.windows.map((w) => ({ ...w, remaining: w.remaining - 60 })),
  }));
  const [quiet, begun] = [history, used].map((rows) =>
    restoreLost(bridgeReadings(rows))
      .history.slice(from - 12, from + 2)
      .map((row) => row.routes)
  );
  assert.deepEqual(begun, quiet);
});

test("the estimate before a five-hour refill does not fall into one minute", () => {
  const from = 11_004;
  const { history } = readPool({
    ...base,
    out: (account) => (account === 0 ? [[from, never]] : []),
    seed: 3,
    sessionCost: 25,
  });
  const steps = (rows: readonly Reading[]) =>
    rows.slice(from - 60, from + 2).map((row, i, all) => {
      const used = (spent(row) ?? 0) - (spent(all[i - 1] ?? row) ?? 0);
      return Math.max(0, used);
    });
  const rows = bridgeReadings(history);
  const heaviest = Math.max(...steps(rows));
  const plan = steps(restoreLost(rows).history);
  assert.ok(heaviest > 0);
  assert.ok(
    Math.max(...plan) <= 3 * heaviest,
    `${plan.join(" ")} for ${heaviest}`
  );
});

// Both limits of the second Codex account refill in minute ten. It is lost two
// minutes later, with one point of its old week left, and 52 of the new used.
test.each([
  { back: never, late: { certain: false, missing: true, used: 51 } },
  // The return shows more than any reading before the loss.
  { back: 30, late: { certain: true, missing: false, used: 60 } },
])(
  "Codex use after a refill counts from there, back in minute $back",
  ({ back, late }) => {
    const refill = start + 10 * minute;
    const history = Array.from({ length: 40 }, (_, i) => {
      const at = start + i * minute;
      const routes = [0, 1].map((account) => {
        const steps = [9999, 0, 52, 60] as const;
        const step = [10, 11, back].filter((from) => i >= from).length;
        const units = account === 0 ? 0 : (steps[step] ?? 0);
        const origin = refill - 5 * week;
        const own = routeAt(
          at,
          [0, units],
          `account-${account}`,
          "gpt-5",
          origin
        );
        const windows = own.windows.map(({ claudeWindow: _name, ...w }) => w);
        const out = account === 1 && i >= 12 && i < back;
        return {
          ...own,
          provider: "codex",
          ...(out
            ? { connected: false, healthy: false, windows: [] }
            : { windows }),
        };
      });
      return sampleAt(at, routes);
    });
    const { doubts } = restoreLost(history);
    assert.deepEqual(
      doubts.map(({ certain, from, missing, used }) => ({
        certain,
        from,
        missing,
        used,
      })),
      [
        {
          certain: false,
          from: start + 5 * minute,
          missing: undefined,
          used: 1,
        },
        { ...late, from: refill },
      ]
    );
  }
);

// Two Codex accounts, whose limits refill one minute apart. The second is lost.
const codexPool = (from: number, refilled: number, idle: boolean) => {
  const cache: LayoutCache = new Map();
  return Array.from({ length: 2 * minutes + 20 }, (_, i) => {
    const at = start + i * minute;
    const routes = [refilled - 1, refilled].map((refill, account) => {
      const origin = start + refill * minute - 60 * session;
      // Twenty pieces of work in each session, none around a refill.
      const usedBy = (time: number) => {
        const into = (time - origin) % session;
        const done = Math.floor(into / (5 * minute)) - 4;
        const sessions = Math.floor((time - origin) / session);
        return 200 * sessions + 10 * Math.max(0, Math.min(20, done));
      };
      const lost = account === 1 && i >= from;
      const now = usedBy(lost ? start + from * minute : at);
      const since = (period: number) =>
        Math.max(0, now - usedBy(at - ((at - origin) % period)));
      const used = [since(session), since(week)];
      const own = routeAt(at, used, `account-${account}`, "gpt-5", origin);
      const windows = own.windows.map(({ claudeWindow: _name, ...w }) => w);
      return {
        ...own,
        provider: "codex",
        ...(lost && !idle
          ? { connected: false, healthy: false, windows: [] }
          : { windows }),
      };
    });
    return sampleAt(at, routes, cache);
  });
};

test.each([1, 2, 3, 4])(
  "a Codex account lost %i minutes after its refill keeps the count, though another refills beside it",
  (after) => {
    const refilled = minutes + 3000;
    const [lost, twin] = [false, true].map((idle) => {
      const rows = codexPool(refilled + after, refilled, idle);
      return forecastOf(evidenceFor(rows, 5, "codex"));
    });
    assert.equal(twin?.quality, "ready");
    assert.deepEqual(
      [lost?.quality, lost?.required, lost?.reason],
      [twin.quality, twin.required, twin.reason]
    );
  }
);

test("an account unread for longer around its loss gives only a minimum", () => {
  const from = 1.5 * minutes;
  const pool: Pool = {
    ...base,
    out: (account) => (account === 1 ? [[from, never]] : []),
    weeks: 3,
  };
  const twin = forecastOf(evidenceOf({ ...pool, idle: true }));
  const odd = forecastOf(
    evidenceOf({ ...pool, unread: (i, a) => a === 1 && from - 10 <= i })
  );
  assert.equal(odd.required, null);
  assert.ok(
    odd.minimumAccounts !== undefined &&
      odd.minimumAccounts <= (twin.required ?? 0)
  );
  // Its use in those minutes is unknown, so it does not count as signed out.
  assert.equal(odd.healthy, 3);
});

test("an account that never served leaves the count alone", () => {
  const full = forecastOf(evidenceOf({ ...base, accounts: 3 }));
  const added = forecastOf(
    evidenceOf({
      ...base,
      out: (account) => (account === 3 ? [[0, never]] : []),
    })
  );
  assert.equal(added.required, full.required);
  assert.deepEqual([added.healthy, added.paid], [3, 4]);
  // It is paid for already.
  assert.equal(added.additional, Math.max(0, (full.additional ?? 0) - 1));
});

test("a provider whose accounts never served stays on the page", () => {
  const { history } = readPool({
    ...base,
    accounts: 2,
    out: () => [[0, never]],
  });
  const row = forecastOf(evidenceFor(history, 5));
  assert.deepEqual(
    [row.healthy, row.paid, row.required, row.additional],
    [0, 2, null, null]
  );
  const [dial] = gaugeView(
    prepareCapacity(evidenceFor(history, 5), [], true)
  ).providers;
  assert.equal(dial?.state, "unavailable");
  assert.ok("signedOut" in dial);
  assert.deepEqual(dial.signedOut, { of: 2, out: 2 });
});

const stagesOf = (accounts: number, waiting: number) => {
  const evidence = evidenceOf({
    ...base,
    accounts: accounts + waiting,
    out: (account) => (account < accounts ? [] : [[0, never]]),
    rate: () => 2,
  });
  const { request, verify } = prepareCapacity(evidence, [2, 9], false, true);
  return projectCapacity(request, verify, "exhausted").stages;
};

test("accounts that never signed in are paid for, and used before buying", () => {
  const plain = stagesOf(3, 0);
  const some = stagesOf(3, 2);
  let paid = 5;
  for (const [i, stage] of some.entries()) {
    const [row] = stage.providers;
    const required = plain[i]?.providers[0]?.required ?? 0;
    assert.equal(row?.required, required);
    // Only what goes beyond all five is new.
    assert.equal(row?.additional, Math.max(0, required - paid));
    paid = Math.max(paid, required);
    assert.equal(stage.monthEndUsd, 25 * paid);
  }
  assert.ok((some[0]?.providers[0]?.required ?? 0) < 5);
  assert.ok((some[2]?.providers[0]?.required ?? 0) > 5);
});

test("the dial says that an account is signed out, and an older page stays as it was", () => {
  const { history } = readPool({
    ...base,
    out: (account) => (account === 1 ? [[2 * minutes + 5, never]] : []),
  });
  const evidence = evidenceFor(history, base.people);
  const { providers } = gaugeView(prepareCapacity(evidence, [], true));
  const latest = history.at(-1)?.at ?? 0;
  assert.deepEqual(providers, [
    {
      observedAt: latest,
      provider: "claude",
      signedOut: { of: 4, out: 1 },
      state: "unavailable",
    },
  ]);
  const view = { providers };
  assert.deepEqual(forGaugeReader(view, { signedOut: true }), view);
  // A page that does not know the field gets what it got before.
  assert.deepEqual(forGaugeReader(view, {}).providers, [
    { observedAt: null, provider: "claude", state: "unavailable" },
  ]);
  const [row] = freshGauges(view, latest + 120_000).providers;
  assert.equal(row?.state, "stale");
});

test("a live refresh of another provider keeps saying who is signed out", () => {
  const { history } = readPool({
    ...base,
    out: (account) => (account === 1 ? [[2 * minutes + 5, never]] : []),
  });
  const cache: LayoutCache = new Map();
  // Beside it a Codex account, whose dial is fine.
  const resetAt = (history.at(-1)?.at ?? 0) + 60 * minute;
  const rows = history.slice(-3).map((row) => {
    const codex = row.routes.slice(3).map((r) => ({
      ...r,
      provider: "codex",
      windows: r.windows
        .slice(0, 2)
        .map(({ bucket, claudeWindow: _name, ...w }) => ({
          ...w,
          bucket: `codex-${bucket}`,
          resetAt,
        })),
    }));
    const routes = [...row.routes, ...codex];
    const sample = { at: row.at, regular: true, routes };
    return openCapture(
      packCapture(Schema.decodeUnknownSync(RecordedMinute)(sample)),
      routes.map((route, i) => (route.provider === "codex" ? 0 : i)),
      cache
    );
  });
  const evidence = evidenceFor(history, base.people);
  const context = (now: number) => ({
    now,
    policy: evidence.policy,
    roster: { ...evidence.roster, cutoff: null },
  });
  const [before, , latest] = rows;
  assert.ok(before && latest);
  const signedOut = { of: 4, out: 1 };
  const plan = gaugePlan(
    {
      providers: [
        {
          observedAt: before.at,
          provider: "claude",
          signedOut,
          state: "unavailable",
        },
        {
          additional: 0,
          additionalAtZero: 0,
          bindingAt: null,
          bound: null,
          distancePoints: 20,
          expiresAt: before.at + minute,
          observedAt: before.at,
          provider: "codex",
          relation: "above",
          reservePercent: 20,
          sparePercent: 40,
          state: "ready",
          weeks: 4,
          window: null,
        },
      ],
    },
    context(before.at),
    before
  );
  const again = reuseGauges(plan, context(latest.at), rows);
  assert.deepEqual(again?.providers[0], {
    observedAt: latest.at,
    provider: "claude",
    signedOut,
    state: "unavailable",
  });
});

test("the monitor keeps its evidence: no verdict while an account is out", () => {
  const pool: Pool = {
    ...base,
    out: (account) => (account === 1 ? [[2 * minutes + 5, never]] : []),
  };
  const row = forecastOf(evidenceOf(pool), false);
  assert.equal(row.required, null);
  assert.notEqual(row.quality, "ready");
});
