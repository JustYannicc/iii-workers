// An account that is signed out or held does no work until it is back. The
// forecast has to say what it says for a pool where it stayed, unused.
import assert from "node:assert/strict";

import { test } from "vitest";

import { week } from "../src/claude-inventory.ts";
import { restoreLost } from "../src/lost-accounts.ts";
import type { Evidence } from "../src/planning.ts";
import { prepareCapacity } from "../src/prepare-capacity.ts";
import { projectCapacity } from "../src/projection.ts";
import type { Reading } from "../src/readings.ts";
import { minute } from "./claude-data.ts";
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
  const starts = [undefined, 1.6 * minutes, undefined, 1.2 * minutes];
  const pool: Pool = {
    ...base,
    out: (account) => {
      const from = starts[account];
      return from === undefined ? [] : [[from, from + 1440]];
    },
    rate: (_week, account) => 1 + account,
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

test("the use nobody saw before a loss counts at the heaviest rate", () => {
  const from = 1.5 * minutes;
  const { history } = readPool({
    ...base,
    out: (account) => (account === 1 ? [[from, never]] : []),
    // A burst in the week before the loss.
    rate: (_week, account) => (account === 1 ? 40 : 1),
    weeks: 2,
  });
  const rows = restoreLost(history).history;
  assert.ok(weekUsed(rows[from]) >= weekUsed(rows[from - 1]) + 40);
  // Nothing more while it is out.
  assert.equal(weekUsed(rows[from + 1000]), weekUsed(rows[from]));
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
