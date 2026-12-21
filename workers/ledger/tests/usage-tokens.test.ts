import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Schema } from "effect";
import { test } from "vitest";

import { Contributions } from "../../gateway/src/team/contributions.ts";
import { accumulate, empty } from "../src/aggregate.ts";
import { quarter, Seal, usageReport } from "../src/contracts.ts";
import type { Turn } from "../src/contracts.ts";
import type { Interval } from "../src/intervals.ts";
import { usageAnswer, usageWindow } from "../src/period.ts";

const decodeSeal = Schema.decodeUnknownSync(Seal, {
  onExcessProperty: "error",
});
const directory = { directoryRevision: 1, directoryHistory: "a".repeat(64) };
const encode = Schema.encodeSync(usageReport.json.output);
const zone = "UTC";
const window = usageWindow(Date.UTC(2026, 0, 20), 1, zone);
const bucket = window.to - quarter;

const group = (
  sealer: Contributions,
  team: string,
  positive: number,
  denials: number
) => {
  const summary = empty();
  for (let i = 0; i < positive + denials; i += 1) {
    const turn: Turn = {
      bucket,
      team,
      model: "basic",
      provider: "example",
      final: true,
      status: i < positive ? "ok" : "denied",
      input: i < positive ? 1 : 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      latencyMs: null,
      waitMs: null,
      generationMs: null,
      peakStreams: null,
      actualUsd: 0,
    };
    const caller = i < positive ? `${team}-${i}` : "denied-owner";
    const delivery = { deliveryId: randomUUID(), turn };
    assert.equal(sealer.admit(delivery, caller, directory), true);
    assert.equal(sealer.complete(delivery, caller), i < positive);
    accumulate(summary, {
      turn,
      cost: null,
      estimate: 0,
      stale: false,
    });
  }
  return { team, model: "basic", provider: "example", summary };
};

const report = (
  denials: number,
  breakdown: boolean,
  positive = 3,
  days: 1 | 7 = 1
) => {
  const range = usageWindow(Date.UTC(2026, 0, 20), days, zone);
  const rows = new Map<number, Interval>();
  for (let start = range.from; start < range.to; start += quarter) {
    rows.set(start, {
      certificate: { bucket: start, poolSafe: false, teams: [] },
      cells: [],
    });
  }
  const sealer = new Contributions();
  const cells =
    positive + denials === 0 ? [] : [group(sealer, "blue", positive, denials)];
  if (breakdown) {
    cells.push(group(sealer, "green", 3, 0));
  }
  const certificate = decodeSeal(sealer.certificate(bucket));
  assert.equal(certificate.witnessVersion, 1);
  assert.equal(certificate.teams.includes("blue"), positive >= 3);
  rows.set(bucket, { certificate, cells });
  return usageAnswer({
    window: range,
    zone,
    days,
    rows,
    breakdown,
    enrollment: range.ranges.map((day) => ({ ...day, total: 7 })),
  });
};

test.each([1, 7] as const)(
  "denials alone leave an idle %i-day report unchanged",
  (days) => {
    const idle = encode(report(0, false, 0, days));
    for (const denials of [1, 2, 97]) {
      assert.deepEqual(encode(report(denials, false, 0, days)), idle);
    }
  }
);

test.each([1, 2])(
  "denials cannot certify a pool or team with %i positive callers",
  (positive) => {
    const denials = 3 - positive;
    const withheld = report(denials, false, positive).current;
    assert.deepEqual(withheld, report(0, false, 0).current);
    assert.deepEqual(withheld.teams, []);
    const mixed = report(denials, true, positive).current;
    assert.deepEqual(mixed.pool, { tokens: positive + 3 });
    assert.deepEqual(mixed.teams, []);
  }
);

test("four requests and three tokens would identify one zero-token final request", () => {
  assert.equal(group(new Contributions(), "blue", 3, 1).summary.requests, 4);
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
