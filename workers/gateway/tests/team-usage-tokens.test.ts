import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Schema } from "effect";
import { quarter, Seal, usageReport } from "ledger/contracts";
import type { Turn } from "ledger/contracts";
import type { Interval, Priced } from "ledger/testing";
import { compact, usageAnswer, usageWindow } from "ledger/testing";
import { test } from "vitest";

import { Contributions } from "../src/team/contributions.ts";

const decodeSeal = Schema.decodeUnknownSync(Seal, {
  onExcessProperty: "error",
});
const directory = { directoryRevision: 1, directoryHistory: "a".repeat(64) };
const encode = Schema.encodeSync(usageReport.json.output);
const zone = "UTC";
const window = usageWindow(Date.UTC(2026, 0, 20, 12), 1, zone);
const bucket = window.to - quarter;

const group = (
  sealer: Contributions,
  team: string,
  positive: number,
  denials: number,
  extra?: Partial<Turn>
) => {
  const attempts: Priced[] = [];
  const settle = (caller: string, values: Partial<Turn>, credited: boolean) => {
    const turn: Turn = {
      bucket,
      team,
      model: "basic",
      provider: "example",
      final: true,
      status: "ok",
      input: 1,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      latencyMs: null,
      waitMs: null,
      generationMs: null,
      peakStreams: null,
      actualUsd: 0,
      ...values,
    };
    const delivery = { deliveryId: randomUUID(), turn };
    assert.equal(sealer.admit(delivery, caller, directory), true);
    assert.equal(sealer.complete(delivery, caller), credited);
    attempts.push({
      turn,
      cost: null,
      estimate: 0,
      stale: false,
    });
  };
  for (let i = 0; i < positive; i += 1) {
    settle(`${team}-${i}`, {}, true);
  }
  for (let i = 0; i < denials; i += 1) {
    settle("denied-owner", { status: "denied", input: 0 }, false);
  }
  if (extra) {
    settle("unknown-owner", { input: 100, output: 1, ...extra }, false);
  }
  return compact(attempts);
};

const read = (
  interval: Interval,
  breakdown: boolean,
  days: 1 | 7 | 30 | 90
) => {
  const range = usageWindow(Date.UTC(2026, 0, 20, 12), days, zone);
  const rows = new Map<number, Interval>();
  for (let start = range.from; start < range.to; start += quarter) {
    rows.set(start, {
      certificate: { bucket: start, poolSafe: false, teams: [] },
      cells: [],
    });
  }
  rows.set(bucket, interval);
  return usageAnswer({
    window: range,
    zone,
    days,
    rows,
    breakdown,
    enrollment: range.ranges.map((day) => ({ ...day, total: 7 })),
  });
};

const report = (
  denials: number,
  breakdown: boolean,
  positive = 3,
  days: 1 | 7 | 30 | 90 = 1,
  extra?: Partial<Turn>
) => {
  const sealer = new Contributions(bucket);
  const cells = group(sealer, "blue", positive, denials, extra);
  if (breakdown) {
    cells.push(...group(sealer, "green", 3, 0));
  }
  const certificate = decodeSeal(sealer.certificate(bucket));
  assert.equal(certificate.witnessVersion, 1);
  assert.equal(certificate.teams.includes("blue"), positive >= 3);
  return read({ certificate, cells }, breakdown, days);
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
  assert.equal(
    group(new Contributions(bucket), "blue", 3, 1)[0]?.summary.requests,
    4
  );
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

test.each([1, 7, 30, 90] as const)(
  "an unmeasured attempt leaves the entire %i-day wire result unchanged",
  (days) => {
    for (const breakdown of [false, true]) {
      const baseline = JSON.stringify(encode(report(0, breakdown, 3, days)));
      for (const extra of [
        { input: null },
        { output: null },
        { input: null, output: null },
        { output: null, model: "different" },
        { input: null, team: "other" },
      ]) {
        assert.equal(
          JSON.stringify(encode(report(0, breakdown, 3, days, extra))),
          baseline
        );
      }
    }
  }
);

const directoryChange = (first: boolean, extra?: "denied" | "unmeasured") => {
  const sealer = new Contributions(bucket);
  const attempts: Priced[] = [];
  const record = (
    caller: string,
    revision: number,
    input: number | null,
    denied = false
  ) => {
    const turn: Turn = {
      bucket,
      team: "blue",
      provider: "example",
      model: "basic",
      final: true,
      status: denied ? "denied" : "ok",
      input,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      latencyMs: null,
      waitMs: null,
      generationMs: null,
      peakStreams: null,
      actualUsd: null,
    };
    const delivery = { deliveryId: randomUUID(), turn };
    assert.equal(
      sealer.admit(delivery, caller, {
        ...directory,
        directoryRevision: revision,
      }),
      true
    );
    assert.equal(sealer.complete(delivery, caller), caller !== "fourth");
    attempts.push({ turn, cost: null, estimate: null, stale: false });
  };
  const fourth = () => {
    if (extra) {
      record(
        "fourth",
        first ? 7 : 8,
        extra === "denied" ? 0 : null,
        extra === "denied"
      );
    }
  };
  if (first) {
    fourth();
  }
  for (const input of [100, 101, 102]) {
    record(`member-${input}`, first ? 8 : 7, input);
  }
  if (!first) {
    fourth();
  }
  return {
    certificate: decodeSeal(sealer.certificate(bucket)),
    cells: compact(attempts),
  };
};

test.each([
  { first: true, extra: "denied" },
  { first: false, extra: "denied" },
  { first: true, extra: "unmeasured" },
  { first: false, extra: "unmeasured" },
] as const)(
  "directory change preserves 303 tokens for a fourth request ($extra, first=$first)",
  ({ first, extra }) => {
    const baseline = directoryChange(first);
    const changed = directoryChange(first, extra);
    for (const days of [1, 7, 30, 90] as const) {
      const before = read(baseline, true, days);
      const after = encode(read(changed, true, days));
      assert.deepEqual(before.current.pool, { tokens: 303 });
      assert.deepEqual(after, encode(before));
    }
  }
);
