import assert from "node:assert/strict";

import { Schema } from "effect";
import { test } from "vitest";

import { accumulate, empty } from "../src/aggregate.ts";
import { quarter, usageReport } from "../src/contracts.ts";
import type { Interval } from "../src/intervals.ts";
import { usageAnswer, usageWindow } from "../src/period.ts";

const encode = Schema.encodeSync(usageReport.json.output);
const zone = "UTC";
const window = usageWindow(Date.UTC(2026, 0, 20), 1, zone);
const bucket = window.to - quarter;

const group = (team: string, denials: number) => {
  const summary = empty();
  for (let i = 0; i < 3 + denials; i += 1) {
    accumulate(summary, {
      turn: {
        bucket,
        team,
        model: "basic",
        provider: "example",
        final: true,
        status: i < 3 ? "ok" : "denied",
        input: i < 3 ? 1 : 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        latencyMs: null,
        waitMs: null,
        generationMs: null,
        peakStreams: null,
        actualUsd: 0,
      },
      cost: null,
      estimate: 0,
      stale: false,
    });
  }
  return { team, model: "basic", provider: "example", summary };
};

const report = (denials: number, breakdown: boolean) => {
  const rows = new Map<number, Interval>();
  for (let start = window.from; start < window.to; start += quarter) {
    rows.set(start, {
      certificate: { bucket: start, poolSafe: false, teams: [] },
      cells: [],
    });
  }
  const cells = [group("blue", denials)];
  if (breakdown) {
    cells.push(group("green", 0));
  }
  const certificate = {
    bucket,
    poolSafe: true,
    teams: cells.map((c) => c.team),
    witnessVersion: 1 as const,
  };
  rows.set(bucket, { certificate, cells });
  return usageAnswer({
    window,
    zone,
    days: 1,
    rows,
    breakdown,
    enrollment: window.ranges.map((range) => ({ ...range, total: 7 })),
  });
};

test("four requests and three tokens would identify one zero-token final request", () => {
  assert.equal(group("blue", 1).summary.requests, 4);
  for (const breakdown of [false, true]) {
    const baseline = report(0, breakdown);
    const result = report(1, breakdown);
    assert.deepEqual(result.current.pool, { tokens: breakdown ? 6 : 3 });
    assert.deepEqual(
      result.current.teams,
      breakdown ? [{ team: "blue", totals: { tokens: 3 } }] : []
    );
    for (const denials of [1, 2, 97]) {
      assert.deepEqual(encode(report(denials, breakdown)), encode(baseline));
    }
  }
});

test("the wire schema drops request counts even if passed to the encoder in both periods", () => {
  const result = report(1, true);
  const totals = { requests: 4, tokens: 3 };
  const period = {
    ...result.current,
    pool: { requests: 7, tokens: 6 },
    teams: [{ team: "blue", totals }],
  };
  const wire = encode({ ...result, previous: period, current: period });
  const expected = {
    ...result.current,
    pool: { tokens: 6 },
    teams: [{ team: "blue", totals: { tokens: 3 } }],
  };
  assert.deepEqual(wire, { ...result, previous: expected, current: expected });
});
