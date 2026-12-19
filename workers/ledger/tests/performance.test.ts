import assert from "node:assert/strict";

import { Effect, Schema } from "effect";
import { Reactivity } from "effect/reactivity";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { test, vi } from "vitest";

import { accumulate, empty, merge, totals } from "../src/aggregate.ts";
import type { Summary } from "../src/aggregate.ts";
import { quarter, Turn } from "../src/contracts.ts";
import { day } from "../src/ingest.ts";
import { estimate } from "../src/prices.ts";
import type { Cost } from "../src/prices.ts";
import { performance } from "../src/queries.ts";
import type { Interval } from "../src/queries.ts";
import { Report } from "../src/report.ts";
import type { Period, Totals } from "../src/report.ts";
import { reportClient } from "./report-client.ts";

const hour = 4 * quarter;
const end = Date.UTC(2026, 0, 15, 23);
const start = end - 2 * day;
const checked = Schema.decodeUnknownSync(Turn);
const ordinary = { input: 2, cache_read: 1, cache_write: 5, output: 10 };
const revised = { ...ordinary, input: 4 };
const other = { input: 3, cache_read: 1, cache_write: 4, output: 6 };

const add = (summary: Summary, value: Turn, cost: Cost | null) => {
  const turn = checked(value);
  accumulate(summary, {
    turn,
    cost,
    estimate: estimate(turn, cost),
    stale: false,
  });
};

const missingFields = [
  "price",
  "input",
  "cacheRead",
  "generationMs",
  "output",
  "actualUsd",
  "cacheWrite",
  "latencyMs",
] as const;
type Missing = (typeof missingFields)[number];

// Remove one observation, or all terminal first-token samples for the second
// day. A nonterminal attempt must never fill in a missing sample.
const addTerminal = (
  summary: Summary,
  turn: Turn,
  cost: Cost,
  i: number,
  lost?: Missing
) => {
  if (lost === "latencyMs" && turn.bucket >= end - day) {
    add(summary, { ...turn, latencyMs: null }, cost);
    return;
  }
  if (turn.bucket === end - quarter && i === 0 && lost !== undefined) {
    if (lost === "price") {
      add(summary, turn, null);
    } else {
      add(summary, { ...turn, [lost]: null }, cost);
    }
    return;
  }
  // A single slow terminal outlier each day distinguishes p95 from max.
  if ((turn.bucket - start) % day === day - quarter && i === 1) {
    add(summary, { ...turn, latencyMs: 10_000 }, cost);
    return;
  }
  add(summary, turn, cost);
};

// Split each model across teams and give the fastest quarter more weight.
// The first model's pinned input price changes at noon on the second day.
const interval = (index: number, lost?: Missing): Interval => {
  const bucket = start + index * quarter;
  const current = bucket >= end - day;
  const h = Math.floor(index / 4) % 24;
  const slot = index % 4;
  const team = slot % 2 === 0 ? "red" : "blue";
  const a = { team, provider: "example", model: "small" };
  const b = { ...a, model: "large" };
  const cost = bucket < end - 12 * hour ? ordinary : revised;
  const fast = slot === 0;
  const slow = current ? 2000 : 1000;
  const later = slot === 3 ? slow : 500;
  const turn: Turn = {
    ...a,
    bucket,
    input: 16 + h,
    cacheRead: 4,
    cacheWrite: 2,
    output: fast ? 2 : 12,
    generationMs: fast ? 500 : 2000,
    latencyMs: fast ? 100 : later,
    actualUsd: 0.125,
    waitMs: 10,
    peakStreams: 1,
    final: true,
    status: "ok",
  };
  const small = empty();
  if (slot === 3) {
    add(
      small,
      {
        ...turn,
        final: false,
        status: "throttled",
        latencyMs: 60_000,
        input: 2,
        cacheRead: 0,
        cacheWrite: 1,
        output: 1,
        generationMs: 1000,
        actualUsd: 0.0625,
      },
      cost
    );
  }
  const busyCount = current ? 6 : 9;
  const count = fast ? busyCount : 3;
  for (let i = 0; i < count; i += 1) {
    addTerminal(small, turn, cost, i, lost);
  }
  const large = empty();
  for (let i = 0; i < 3; i += 1) {
    add(
      large,
      {
        ...turn,
        ...b,
        input: 6,
        cacheRead: 2,
        cacheWrite: 1,
        output: 5,
        generationMs: fast ? 1000 : 3000,
        latencyMs: current ? 750 : 350,
        actualUsd: 0.25,
        status: fast && i === 0 ? "failed" : "ok",
      },
      other
    );
  }
  return {
    certificate: {
      bucket,
      poolSafe: true,
      teams: [team],
      segments: true,
      cells: [a, b],
    },
    cells: [
      { ...a, summary: small },
      { ...b, summary: large },
    ],
  };
};
const pair = (lost?: Missing) =>
  Array.from({ length: 192 }, (_, index) => interval(index, lost));

const read = async (rows: readonly Interval[], now = end + 9 * hour) => {
  const run = Effect.gen(function* compareDays() {
    yield* TestClock.setTime(now);
    const client = yield* reportClient((text, params) => {
      assert.match(text, /FROM ledger_intervals/u);
      assert.deepEqual(params, [start, end]);
      return Effect.succeed(rows);
    });
    const report = yield* performance(() =>
      Effect.succeed({ since: start, intervals: [] })
    ).pipe(Effect.provideService(SqlClient.SqlClient, client));
    return Schema.decodeUnknownSync(Report, { onExcessProperty: "error" })(
      report
    );
  });
  vi.stubEnv("LEDGER_ZONE", "Europe/Berlin");
  vi.stubEnv("LEDGER_BREAKDOWN", "enabled");
  try {
    return await Effect.runPromise(
      run.pipe(Effect.provide([Reactivity.layer, TestClock.layer()]))
    );
  } finally {
    vi.unstubAllEnvs();
  }
};

const micros = (amount: number | undefined | null, expected: number) => {
  assert.ok(amount !== undefined && amount !== null);
  assert.ok(Math.abs(amount * 1_000_000 - expected) < 1e-7);
};

test("each four-quarter sum keeps fresh input, reads, writes and output at their pinned prices", () => {
  const rows = pair();
  for (let i = 0; i < 48; i += 1) {
    const sum = empty();
    for (const row of rows.slice(4 * i, 4 * i + 4)) {
      for (const cell of row.cells) {
        merge(sum, cell.summary);
      }
    }
    const result = totals(sum);
    const n = i < 24 ? 18 : 15;
    const fresh = n * (10 + (i % 24)) + 1;
    const reads = 4 * n;
    const writes = 2 * n + 1;
    const output = 2 * (n - 9) + 9 * 12 + 1;
    // The second model contributes 12 attempts with 3 fresh, 2 read,
    // 1 written and 5 output tokens each, at 540 mixed or 576 fresh micros.
    assert.ok(
      result.input !== null &&
        result.cacheRead !== null &&
        result.cacheWrite !== null
    );
    assert.equal(
      result.input - result.cacheRead - result.cacheWrite,
      fresh + 36
    );
    assert.equal(result.cacheRead, reads + 24);
    assert.equal(result.cacheWrite, writes + 12);
    assert.equal(result.output, output + 60);
    const rate = i < 36 ? 2 : 4;
    const mixed = fresh * rate + reads + 5 * writes + 10 * output + 540;
    const allFresh = (fresh + reads + writes) * rate + 10 * output + 576;
    micros(result.estimatedUsd, mixed);
    micros(result.allFreshUsd, allFresh);
    micros(result.cacheSavingsUsd, allFresh - mixed);
    assert.equal(result.actualUsd, n * 0.125 + 0.0625 + 3);
  }
});

const model = (period: Period, name: string): Totals => {
  const found = period.models.find((row) => row.model === name);
  assert.ok(found);
  return found.totals;
};

test("performance merges terminal histograms and divides total output by total generation seconds", async () => {
  const report = await read(pair());
  assert.equal(report.unequalExposure, false);
  for (const p of [report.previous, report.current]) {
    const current = p === report.current;
    assert.equal(p.from, current ? end - day : start);
    assert.equal(p.to, p.from + day);
    assert.equal(p.state, "complete");
    assert.equal(p.models.length, 2);
    const small = model(p, "small");
    const large = model(p, "large");
    // At 100 ms there are 9/18 then 6/15 first tokens per hour.
    // Three land in the tail. Retries add work but no terminal latency.
    assert.equal(small.requests, current ? 360 : 432);
    assert.equal(small.attempts, small.requests + 24);
    assert.equal(small.throttles, 24);
    assert.equal(small.failures, 0);
    assert.equal(small.p50Ms, current ? 500 : 100);
    assert.equal(small.p95Ms, current ? 2000 : 1000);
    assert.equal(small.output, current ? 2904 : 3048);
    assert.equal(small.tokensPerSecond, current ? 2904 / 528 : 3048 / 564);
    micros(small.estimatedUsd, current ? 59_652 : 55_272);
    micros(small.allFreshUsd, current ? 61_044 : 54_336);
    micros(small.cacheSavingsUsd, current ? 1392 : -936);
    assert.equal(large.requests, 288);
    micros(large.estimatedUsd, 12_960);
    micros(large.allFreshUsd, 13_824);
    assert.equal(large.failures, 24);
    assert.equal(large.errorRate, 24 / 288);
    assert.equal(large.p50Ms, current ? 750 : 350);
    assert.equal(large.p95Ms, current ? 750 : 350);
    assert.equal(large.output, 1440);
    assert.equal(large.tokensPerSecond, 1440 / 720);
    assert.equal(p.pool?.errorRate, 24 / (small.requests + 288));
    assert.equal(p.pool?.cacheShare, current ? 2016 / 11_676 : 2304 / 13_656);
    assert.equal(p.pool?.actualUsd, current ? 118.5 : 127.5);
  }
});

test.each([0, 45, 95, 96, 133, 191])(
  "missing quarter %i withholds only its day",
  async (index) => {
    const rows = pair();
    const full = await read(rows);
    const result = await read(rows.toSpliced(index, 1));
    const missing = index < 96 ? result.previous : result.current;
    assert.equal(missing.state, "missing");
    assert.equal(missing.pool, null);
    assert.deepEqual(missing.teams, []);
    assert.deepEqual(missing.models, []);
    if (index < 96) {
      assert.deepEqual(result.current, full.current);
    } else {
      assert.deepEqual(result.previous, full.previous);
    }
  }
);

test.each(missingFields)(
  "a missing %s leaves unrelated daily measurements intact",
  async (lost) => {
    const full = await read(pair());
    const result = await read(pair(lost));
    assert.deepEqual(result.previous, full.previous);
    assert.deepEqual(
      model(result.current, "large"),
      model(full.current, "large")
    );
    const current = model(result.current, "small");
    assert.equal(current.actualUsd, lost === "actualUsd" ? null : 46.5);
    assert.equal(
      current.tokensPerSecond,
      lost === "output" || lost === "generationMs" ? null : 2904 / 528
    );
    assert.equal(current.p50Ms, lost === "latencyMs" ? null : 500);
    assert.equal(current.p95Ms, lost === "latencyMs" ? null : 2000);
    assert.equal(current.input, lost === "input" ? null : 9948);
    assert.equal(current.cacheRead, lost === "cacheRead" ? null : 1440);
    assert.equal(
      current.cacheShare,
      lost === "input" || lost === "cacheRead" ? null : 1440 / 9948
    );
    assert.equal(current.cacheWrite, lost === "cacheWrite" ? null : 744);
    assert.equal(current.output, lost === "output" ? null : 2904);
    if (
      lost === "generationMs" ||
      lost === "actualUsd" ||
      lost === "latencyMs"
    ) {
      micros(current.estimatedUsd, 59_652);
    } else {
      assert.equal(current.estimatedUsd, null);
      assert.equal(current.allFreshUsd, null);
      assert.equal(current.cacheSavingsUsd, null);
      assert.equal(result.current.pool?.estimatedUsd, null);
    }
  }
);

test.each([Date.UTC(2026, 2, 30, 12), Date.UTC(2026, 9, 26, 12)])(
  "a clock change before %i withholds both windows before reading intervals",
  async (now) => {
    const report = await read([], now);
    assert.equal(report.unequalExposure, true);
    assert.equal(report.previous.state, "suppressed");
    assert.equal(report.current.state, "suppressed");
  }
);
