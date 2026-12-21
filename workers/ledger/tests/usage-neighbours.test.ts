import assert from "node:assert/strict";

import { test } from "vitest";

import { accumulate, empty } from "../src/aggregate.ts";
import type { Summary } from "../src/aggregate.ts";
import { quarter } from "../src/contracts.ts";
import type { Interval } from "../src/intervals.ts";
import type { Days } from "../src/period.ts";
import { summedQuarters, usageAnswer, usageWindow } from "../src/period.ts";

const version = { witnessVersion: 1 } as const;

const summaryOf = (requests: number): Summary => ({
  ...empty(),
  requests,
  attempts: requests,
  input: requests * 100,
});

const cell = (team: string, requests: number) => ({
  team,
  model: "basic",
  provider: "example",
  measuredTokens: requests * 100,
  summary: summaryOf(requests),
});

const solo = (bucket: number, poolDaySafe = false) => ({
  certificate: {
    bucket,
    poolSafe: false,
    teams: [],
    ...version,
    poolDaySafe,
  },
  cells: [cell("red", 3)],
});

test("only all mode releases three solo quarters certified by the final seal", () => {
  const rows = [solo(0), solo(quarter), solo(2 * quarter, true)];
  assert.deepEqual(summedQuarters(rows), []);
  const all = summedQuarters(rows, "all");
  assert.deepEqual(all, rows);
  assert.equal(
    all
      .flatMap((row) => row.cells)
      .reduce((sum, c) => sum + c.summary.requests, 0),
    9
  );
  assert.deepEqual(summedQuarters([solo(0, true), solo(quarter)], "all"), []);
});

const fullDay = 96 * quarter;
const days = [1, 7, 30, 90] as const;
const zone = "UTC";
const now = Date.UTC(2026, 0, 20);
const certified = (bucket: number) => ({
  certificate: { bucket, ...version, poolSafe: true, teams: ["green", "blue"] },
  cells: [cell("blue", 6), cell("green", 4)],
});

const history = (length: Days, at = now + fullDay / 2) => {
  const window = usageWindow(at, length, zone);
  const rows = new Map<number, Interval>();
  for (let bucket = window.from; bucket < window.to; bucket += quarter) {
    rows.set(bucket, {
      certificate: { bucket, poolSafe: false, teams: [] },
      cells: [],
    });
  }
  const lost = new Set<number>();
  const answer = (breakdown = true) =>
    usageAnswer({
      days: length,
      zone,
      window,
      rows,
      lost,
      breakdown,
      enrollment: window.ranges.map((range) => ({ ...range, total: 9 })),
    });
  return { rows, answer, lost };
};

test("even a supplied certified row stays hidden before the day is released", () => {
  const { rows, answer } = history(1, now);
  const bucket = now - quarter;
  rows.delete(bucket);
  const absent = answer();
  assert.equal(absent.current.state, "missing");
  rows.set(bucket, certified(bucket));
  assert.deepEqual(answer(), absent);
});

test("identical usage needs a pool certificate and separate team evidence", () => {
  const { rows, answer } = history(1);
  const bucket = now - quarter;
  const blue = cell("blue", 3);
  accumulate(blue.summary, {
    turn: {
      bucket,
      team: blue.team,
      provider: blue.provider,
      model: blue.model,
      status: "interrupted",
      final: false,
      input: 5,
      output: 2,
      cacheRead: 0,
      cacheWrite: 0,
      latencyMs: null,
      waitMs: null,
      generationMs: null,
      peakStreams: null,
      actualUsd: null,
    },
    cost: null,
    estimate: null,
    stale: false,
  });
  blue.measuredTokens += 7;
  const cells = [blue, cell("green", 3)];
  const certificate = {
    bucket,
    ...version,
    poolSafe: true,
    teams: ["blue", "green"],
  };
  rows.set(bucket, { certificate, cells });
  const released = answer().current;
  assert.deepEqual(released.pool, { tokens: 607 });
  assert.deepEqual(released.teams, [{ team: "blue", totals: { tokens: 307 } }]);
  const poolOnly = { ...certificate, teams: [] };
  rows.set(bucket, { certificate: poolOnly, cells });
  assert.deepEqual(answer().current, { ...released, teams: [] });
  rows.set(bucket, { certificate: { ...poolOnly, poolSafe: false }, cells });
  assert.deepEqual(answer().current, {
    from: now - fullDay,
    to: now,
    state: "complete",
    pool: { tokens: 0 },
    tokensPerPersonPerDay: 0,
    teams: [],
  });
});

test("a lone extra team cannot change which certified teams appear", () => {
  const { rows, answer } = history(1);
  const bucket = now - quarter;
  const active = certified(bucket);
  rows.set(bucket, active);
  const before = answer().current.teams;
  assert.deepEqual(
    before.map(({ team }) => team),
    ["blue"]
  );
  active.cells.push(cell("red", 1));
  assert.equal(JSON.stringify(answer().current.teams), JSON.stringify(before));
});

test.each(days)(
  "excluded solo and pair activity leaves the whole %i-day report byte-identical",
  (length) => {
    const { rows, answer } = history(length);
    const bucket = now - fullDay;
    rows.set(bucket, certified(bucket));
    const reference = JSON.stringify(answer());
    for (const count of [1, 2, 50]) {
      rows.set(bucket + quarter, {
        certificate: { bucket: bucket + quarter, poolSafe: false, teams: [] },
        cells:
          count === 1
            ? [cell("blue", 1)]
            : [cell("blue", count), cell("red", count)],
      });
      assert.equal(JSON.stringify(answer()), reference);
    }
    const changed = certified(bucket);
    changed.cells.push(cell("blue", 1));
    rows.set(bucket, changed);
    assert.notEqual(JSON.stringify(answer()), reference);
    assert.equal(answer().current.pool?.tokens, 1100);
    assert.equal(answer().current.teams[0]?.totals.tokens, 700);
    assert.deepEqual(answer(false).current.teams, []);
  }
);

test.each([7, 30, 90] as const)(
  "a %i-day window skips the same days as the daily report",
  (length) => {
    const { rows, answer } = history(length);
    const bucket = now - fullDay;
    rows.set(bucket - fullDay, certified(bucket - fullDay));
    const reference = answer().current;
    assert.equal(reference.pool?.tokens, 1000);
    assert.equal(reference.tokensPerPersonPerDay, 1000 / (9 * length));
    for (const i of [0, 1, 95]) {
      const start = bucket + i * quarter;
      rows.set(start, solo(start, i === 95));
    }
    assert.deepEqual(answer().current, reference);
    rows.delete(bucket);
    assert.deepEqual(answer().current, reference);
  }
);

test("fully sealed days without a certified quarter look idle, even with a day certificate", () => {
  const { rows, answer } = history(1);
  const bucket = now - fullDay;
  const idle = answer().current;
  assert.equal(idle.pool?.tokens, 0);
  assert.equal(idle.state, "complete");
  rows.delete(bucket);
  const missing = answer().current;
  assert.equal(missing.state, "missing");
  assert.equal(missing.pool, null);
  assert.equal(missing.tokensPerPersonPerDay, null);
  for (const i of [0, 1, 95]) {
    const start = bucket + i * quarter;
    rows.set(start, solo(start, i === 95));
    assert.deepEqual(answer().current, idle);
  }
});

test("team figures exclude days without their own quarter certificate", () => {
  const { rows, answer } = history(7);
  const bucket = now - fullDay;
  rows.set(bucket, certified(bucket));
  const before = answer().current;
  for (const requests of [2, 30]) {
    const start = bucket - fullDay;
    rows.set(start, {
      certificate: { bucket: start, ...version, poolSafe: true, teams: [] },
      cells: [cell("blue", requests), cell("red", 4)],
    });
    assert.equal(
      JSON.stringify(answer().current.teams),
      JSON.stringify(before.teams)
    );
    assert.equal(answer().current.pool?.tokens, (14 + requests) * 100);
  }
});

test("a short quarter cannot release pool or team totals on its flag alone", () => {
  const { rows, answer } = history(1);
  const bucket = now - quarter;
  const certificate = {
    bucket,
    ...version,
    poolSafe: true,
    teams: ["blue", "red"],
  };
  rows.set(bucket, { certificate, cells: [cell("blue", 2)] });
  assert.deepEqual(answer().current.pool, { tokens: 0 });
  rows.set(bucket, { certificate, cells: [cell("blue", 2), cell("red", 5)] });
  assert.deepEqual(answer().current.teams, []);
});

test("a team's excluded quarter cannot move its daily figure even in a certified pool", () => {
  const { rows, answer } = history(1);
  const bucket = now - fullDay;
  rows.set(bucket, certified(bucket));
  const reference = answer().current;
  rows.set(bucket + quarter, {
    certificate: {
      bucket: bucket + quarter,
      ...version,
      poolSafe: true,
      teams: ["green"],
    },
    cells: [cell("blue", 1), cell("green", 4)],
  });
  assert.equal(answer().current.pool?.tokens, 1500);
  assert.equal(
    JSON.stringify(answer().current.teams),
    JSON.stringify(reference.teams)
  );
});

test("a second model's public rate cannot turn cost and input into a lone member's draw", () => {
  const { rows, answer } = history(1);
  const bucket = now - quarter;
  const first = cell("blue", 3);
  const second = cell("blue", 1);
  second.model = "premium";
  first.summary.input = 50;
  first.measuredTokens = 50;
  second.summary.input = 7;
  second.measuredTokens = 7;
  first.summary.estimatedUsd = 50 / 1_000_000;
  second.summary.estimatedUsd = 14 / 1_000_000;
  rows.set(bucket, {
    certificate: {
      bucket,
      ...version,
      poolSafe: true,
      teams: ["green", "blue"],
    },
    cells: [first, second, cell("green", 3)],
  });
  const { pool, teams } = answer().current;
  assert.deepEqual(teams, [{ team: "blue", totals: { tokens: 57 } }]);
  assert.deepEqual(pool, { tokens: 357 });
  assert.deepEqual(Object.keys(answer().current).toSorted(), [
    "from",
    "pool",
    "state",
    "teams",
    "to",
    "tokensPerPersonPerDay",
  ]);
});

test("admission-only seals cannot certify a day or a team", () => {
  const { rows, answer } = history(1);
  const bucket = now - quarter;
  const legacy = {
    certificate: {
      bucket,
      poolSafe: true,
      poolDaySafe: true,
      teams: ["green", "blue"],
    },
    cells: [cell("blue", 6), cell("green", 5)],
  };
  rows.set(bucket, legacy);
  assert.deepEqual(answer().current.pool, { tokens: 0 });
  assert.deepEqual(summedQuarters([legacy], "all"), []);
  rows.set(bucket - quarter, certified(bucket - quarter));
  assert.equal(answer().current.pool?.tokens, 1000);
  assert.equal(answer().current.teams[0]?.totals.tokens, 600);
});

test("a certified quarter keeps its measured sum when both summary counters are unknown", () => {
  const { rows, answer } = history(1);
  const bucket = now - quarter;
  const active = certified(bucket);
  rows.set(bucket, active);
  const baseline = answer();
  for (const item of active.cells) {
    item.summary.input = null;
    item.summary.output = null;
    item.summary.attempts += 1;
  }
  assert.deepEqual(answer(), baseline);
});

test("one legacy cell excludes its entire quarter even with known counters", () => {
  const { rows, answer } = history(1);
  const bucket = now - quarter;
  const idle = answer();
  const legacy = {
    team: "red",
    provider: "example",
    model: "basic",
    summary: cell("red", 4).summary,
  };
  const active = certified(bucket);
  const mixed = { ...active, cells: [...active.cells, legacy] };
  rows.set(bucket, mixed);
  assert.deepEqual(answer(), idle);
  assert.deepEqual(summedQuarters([mixed], "all"), []);
  rows.set(bucket - quarter, certified(bucket - quarter));
  const expected = answer();
  assert.equal(expected.current.pool?.tokens, 1000);
  legacy.summary.output = null;
  assert.deepEqual(answer(), expected);
});

test("the pool average scales the same total and the team remainder stays whole", () => {
  const { rows, answer } = history(1);
  const bucket = now - quarter;
  const current = certified(bucket);
  const [blue, green] = current.cells;
  assert.ok(blue && green);
  blue.summary.input = 60;
  blue.measuredTokens = 60;
  green.summary.input = 102;
  green.measuredTokens = 102;
  rows.set(bucket, current);
  rows.set(bucket - fullDay, certified(bucket - fullDay));
  const report = answer();
  const { pool, tokensPerPersonPerDay } = report.current;
  const team = report.current.teams[0]?.totals;
  assert.ok(pool && team);
  assert.equal(pool.tokens, 162);
  assert.equal(tokensPerPersonPerDay, 18);
  assert.equal(team.tokens, 60);
  assert.equal(pool.tokens - team.tokens, 102);
  assert.equal(report.previous.pool?.tokens, 1000);
  assert.equal(report.previous.tokensPerPersonPerDay, 1000 / 9);
});

test.each(days)(
  "a loss in a %i-day window removes only its own certified usage",
  (length) => {
    const { rows, answer, lost } = history(length);
    const last = now - quarter;
    const before = last - quarter;
    rows.set(before, certified(before));
    rows.set(before - quarter, solo(before - quarter, true));
    const reference = answer();
    assert.equal(reference.current.pool?.tokens, 1000);
    assert.equal(reference.current.teams[0]?.totals.tokens, 600);
    rows.set(last, certified(last));
    assert.equal(answer().current.pool?.tokens, 2000);
    lost.add(last);
    assert.equal(answer().current.state, "missing");
    rows.delete(last);
    assert.deepEqual(answer(), reference);
    rows.delete(before);
    lost.add(before);
    const zero = answer().current;
    assert.equal(zero.state, "complete");
    assert.deepEqual(zero.pool, { tokens: 0 });
    assert.deepEqual(zero.teams, []);
  }
);

test("finalized losses do not release a day early", () => {
  const { rows, lost, answer } = history(1, now + 65 * 60_000 - 1);
  rows.delete(now - quarter);
  lost.add(now - quarter);
  assert.equal(answer().current.state, "missing");
});
