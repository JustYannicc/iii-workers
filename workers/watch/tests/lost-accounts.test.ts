// An account that is signed out or held does no work until it is back. The
// forecast has to say what it says for a pool where it stayed, unused.
import assert from "node:assert/strict";

import { Effect, Schema } from "effect";
import { test } from "vitest";

import { published } from "../src/capacity-forecast.ts";
import { openCapture, recapture } from "../src/capture-format.ts";
import { packCapture } from "../src/capture-layout.ts";
import type { LayoutCache } from "../src/capture-layout.ts";
import { week } from "../src/claude-inventory.ts";
import { RecordedMinute } from "../src/contracts.ts";
import { gaugeView } from "../src/gauge-projection.ts";
import { restoreLost } from "../src/lost-accounts.ts";
import type { Evidence } from "../src/planning.ts";
import { prepareCapacity } from "../src/prepare-capacity.ts";
import { projectCapacity } from "../src/projection.ts";
import type { Reading, RouteReading } from "../src/readings.ts";
import { minute, start } from "./claude-data.ts";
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
  assert.equal(weekUsed(rows[from - 1]), 0);
  assert.ok(weekUsed(rows[from]) >= 3);
  // Nothing more while it is out.
  assert.equal(weekUsed(rows[from + 1000]), weekUsed(rows[from]));
  assert.equal(doubts[0]?.used, weekUsed(rows[from]));
  const measured = restoreLost(history, false);
  assert.equal(weekUsed(measured.history[from]), 0);
  assert.deepEqual(measured.doubts, []);
});

test("an estimate that lifts one week over the next does not hide growth", () => {
  const use = [
    [1, 3, 1, 1],
    [1, 0, 1, 2],
    [2, 0, 2, 2],
    [2, 0, 3, 3],
  ];
  const pool: Pool = {
    accounts: 4,
    // The last minute at which week one still ends below week two.
    out: (account) => (account === 1 ? [[3513, never]] : []),
    people: 5,
    rate: (week_, account) =>
      use[Math.max(0, Math.min(3, week_))]?.[account] ?? 0,
  };
  const need = (idle: boolean) => {
    const { request, verify } = prepareCapacity(
      evidenceOf({ ...pool, idle }),
      [15],
      false,
      true
    );
    const { stages } = projectCapacity(request, verify, "exhausted");
    return stages.map((stage) => stage.providers[0]?.required);
  };
  assert.deepEqual(need(false), need(true));
});

// The last readings of the first account before a minute, changed.
const changed = (
  history: readonly Reading[],
  [from, to]: readonly [from: number, to: number],
  change: (route: RouteReading) => RouteReading
) =>
  history.map((row, i) =>
    from <= i && i < to
      ? recapture(
          row,
          row.routes.map((r) => (r.account === "account-0" ? change(r) : r)),
          new Map()
        )
      : row
  );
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
    const [session] = seen[from - 1]?.routes[0]?.windows ?? [];
    assert.ok(session && session.remaining < 10_000);
    for (const history of [
      historyOf(at - 10_000),
      seen,
      changed(seen, [from - 5, from], undated),
    ]) {
      assert.deepEqual(pageOf(history), quiet);
    }
  }
);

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
    out: (account) => (account === 0 ? [[2 * minutes, never]] : []),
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
  // Its limits no longer fit. The provider waits for it, and nothing throws.
  assert.deepEqual(restored[51], rows[51]);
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
    history: restoreLost(evidence.history, false).history,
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

test("the monitor keeps its evidence: no verdict while an account is out", () => {
  const pool: Pool = {
    ...base,
    out: (account) => (account === 1 ? [[2 * minutes + 5, never]] : []),
  };
  const row = forecastOf(evidenceOf(pool), false);
  assert.equal(row.required, null);
  assert.notEqual(row.quality, "ready");
});
