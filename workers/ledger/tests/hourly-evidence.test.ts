import assert from "node:assert/strict";

import { cutoffMessage } from "pool-restore";
import { telemetryScope } from "pool-restore/telemetry";
import { test } from "vitest";

import { quarter } from "../src/contracts.ts";
import { committed, matchedHours, unchanged } from "../src/hourly-evidence.ts";
import {
  attest,
  commitments,
  coverage,
  cutoff,
  end,
  hex,
  idle,
  issuer,
  now,
  signed,
  start,
  stored,
  stranger,
  telemetryOf,
  trust,
} from "./hourly-evidence-fixture.ts";

const window = [start, end] as const;
const good = commitments(idle);
const size = (map: ReadonlyMap<number, string>) => map.size;
// Sign a payload directly, past telemetryMessage's own checks.
const raw = (telemetry: ReturnType<typeof telemetryOf>) =>
  signed(
    cutoffMessage("telemetry", cutoff, {
      version: 1,
      coverage: { firstBucket: start, intervalDays: 181 },
      telemetry,
    }),
    issuer.privateKey
  );

test("fresh, signed, in-scope evidence commits to every quarter of the window", () => {
  const digests = committed(good, now, ...window);
  assert.equal(size(digests), 192);
  assert.ok(unchanged(digests, committed(good, now, ...window)));
});

test("untrusted, stale, foreign or wrong-scope evidence commits to nothing", () => {
  const flipped = `${good.evidence.signature.slice(0, -1)}${
    good.evidence.signature.endsWith("0") ? "1" : "0"
  }`;
  const elsewhere = { ...cutoff, scope: telemetryScope("other") };
  const cases = [
    [
      "altered signature",
      { ...good, evidence: { ...good.evidence, signature: flipped } },
    ],
    ["empty evidence", { ...good, evidence: { message: "", signature: "" } }],
    [
      "unpinned issuer",
      { ...good, trust: { ...trust, publicKey: hex(stranger.publicKey) } },
    ],
    [
      "another recovery point",
      { ...good, trust: { ...trust, cutoffId: "c".repeat(64) } },
    ],
    ["another pool", { ...good, coverage: { ...coverage, pool: "other" } }],
    [
      "another coverage",
      { ...good, coverage: { ...coverage, intervalDays: 180 } },
    ],
    [
      "evidence for another pool",
      {
        trust: { ...trust, scope: elsewhere.scope },
        evidence: attest(telemetryOf(idle), elsewhere, {
          ...coverage,
          pool: "other",
        }),
        coverage,
      },
    ],
    [
      "another domain",
      {
        ...good,
        evidence: signed(
          cutoffMessage("access", cutoff, {
            version: 1,
            coverage: { firstBucket: start, intervalDays: 181 },
            telemetry: telemetryOf(idle),
          }),
          issuer.privateKey
        ),
      },
    ],
  ] as const;
  for (const [name, evidence] of cases) {
    assert.equal(size(committed(evidence, now, ...window)), 0, name);
  }
});

test("evidence is fresh up to its maximum age, and the caller's own time is ignored", () => {
  assert.equal(size(committed(good, end + trust.maxAgeMs, ...window)), 192);
  assert.equal(size(committed(good, end + trust.maxAgeMs + 1, ...window)), 0);
  const claimed = { ...good, trust: { ...trust, nowMs: now } };
  assert.equal(
    size(committed(claimed, end + trust.maxAgeMs + 1, ...window)),
    0
  );
});

test("gapped, duplicated, miscounted or unfenced seals commit to nothing", () => {
  const gap = telemetryOf(idle.filter((_, i) => i !== 100));
  const twice = telemetryOf([...idle.slice(0, 8), ...idle.slice(7)]);
  const miscounted = {
    ...telemetryOf(idle),
    counts: { ...telemetryOf(idle).counts, seals: 193 },
  };
  const late = telemetryOf([...idle, stored(end, [], end)]);
  // A second, different digest for one bucket, with the count of distinct buckets.
  const conflicting = telemetryOf([
    ...idle.slice(0, 8),
    stored(start + 7 * quarter, [{ team: "x" }], start + 7 * quarter),
    ...idle.slice(8),
  ]);
  const conflict = {
    ...conflicting,
    counts: { ...conflicting.counts, seals: 192 },
  };
  for (const [name, telemetry] of [
    ["gap", gap],
    ["duplicate", twice],
    ["miscount", miscounted],
    ["after the fence", late],
    ["two digests for one quarter", conflict],
  ] as const) {
    assert.equal(
      size(committed({ ...good, evidence: raw(telemetry) }, now, ...window)),
      0,
      name
    );
  }
  // A coverage that starts a quarter earlier than any seal has a gap.
  const wider = { ...coverage, firstBucket: start - quarter };
  const gapped = {
    ...good,
    coverage: wider,
    evidence: attest(telemetryOf(idle), cutoff, wider),
  };
  assert.equal(
    size(committed(gapped, now, ...window)),
    0,
    "gap before the window"
  );
});

test("hours after the recovery point stay uncommitted", () => {
  const fence = end - 96 * quarter;
  const early = {
    ...cutoff,
    cutoffId: "d".repeat(64),
    fencedAtMs: fence,
    capturedAtMs: fence + 10,
  };
  const partial = {
    trust: { ...trust, cutoffId: early.cutoffId, maxAgeMs: 2 * 86_400_000 },
    evidence: attest(telemetryOf(idle.slice(0, 96)), early, coverage),
    coverage,
  };
  const digests = committed(partial, now, ...window);
  assert.equal(size(digests), 96);
  assert.ok(!unchanged(digests, committed(good, now, ...window)));
});

test("an hour counts only when its four rows are exactly the committed ones", () => {
  const digests = committed(good, now, ...window);
  const rows = idle.map(({ body }) => ({ body }));
  assert.equal(matchedHours(start, digests, rows).length, 192);
  const erased = rows.with(
    1,
    stored(start + quarter, [{ team: "x" }], start + quarter)
  );
  assert.equal(matchedHours(start, digests, erased).length, 188);
  assert.equal(matchedHours(start, digests, rows.toSpliced(5, 1)).length, 188);
  assert.deepEqual(matchedHours(start, digests, [...rows, { body: "{" }]), []);
  const extra = JSON.stringify({
    bucket: end,
    cells: [],
    certificate: {},
    more: 1,
  });
  assert.deepEqual(
    matchedHours(start, digests, [...rows, { body: extra }]),
    []
  );
});
