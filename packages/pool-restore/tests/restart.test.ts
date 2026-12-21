import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";

import { test } from "vitest";

import { cutoffMessage } from "../src/index.ts";
import {
  telemetryMessage,
  telemetryScope,
  verifyTelemetry,
} from "../src/telemetry.ts";
import type { Coverage, Restart, Telemetry } from "../src/telemetry.ts";

const issuer = generateKeyPairSync("ed25519");
const day = 86_400_000;
const quarter = 900_000;
const first = 100 * day;
const lost = first + quarter;
const end = lost + 2 * quarter;
const base = { pool: "synthetic", firstBucket: first, intervalDays: 31 };
const policy = { ...base, restartFrom: lost };
const cutoff = {
  scope: telemetryScope(base.pool),
  cutoffId: "a".repeat(64),
  fencedAtMs: end,
  capturedAtMs: end + 1,
};
const trust = {
  domain: "telemetry",
  scope: cutoff.scope,
  cutoffId: cutoff.cutoffId,
  nowMs: cutoff.capturedAtMs,
  maxAgeMs: 200 * day,
  publicKey: issuer.publicKey
    .export({ type: "spki", format: "der" })
    .toString("hex"),
} as const;
const digest = "c".repeat(64);
const other = "d".repeat(64);
const generation = 2;
const writer = {
  generation,
  poolHash: createHash("sha256").update(base.pool).digest("hex"),
  digest,
};
const cursor = { first: lost, next: end, generation, digest };
const range = {
  first: lost,
  through: lost,
  generation,
  finalizedAt: lost + quarter,
  digest,
};
const loss = { bucket: lost, generation, digest };
const admission = { key: digest, bucket: lost, digest };
const counts = {
  writers: 1,
  cursors: 1,
  ranges: 1,
  losses: 1,
  admissions: 1,
} as const;
const after = {
  counts,
  writer,
  cursor,
  ranges: [range],
  losses: [loss],
  admissions: [admission],
};
const before = {
  ...after,
  counts: { ...counts, ranges: 0, losses: 0 },
  ranges: [],
  losses: [],
};
const inside = { ...after, ranges: [{ ...range, finalizedAt: null }] };
const intervals = (...buckets: number[]): Telemetry => ({
  counts: { attempts: 1, outbox: 0, seals: buckets.length, rates: 0 },
  deliveries: [{ ...admission, state: "recorded" }],
  seals: buckets.map((bucket) => ({ bucket, digest })),
  rates: [],
});
const gap = intervals(first, lost + quarter);
const full = intervals(first, lost, lost + quarter);
const signed = (message: string) => ({
  message,
  signature: sign(null, Buffer.from(message), issuer.privateKey).toString(
    "hex"
  ),
});
const source = (
  restart: Restart,
  telemetry = gap,
  coverage: Coverage = policy
) => signed(telemetryMessage(cutoff, coverage, telemetry, restart));
const verify = (
  evidence: ReturnType<typeof signed>,
  restart: Restart,
  telemetry = gap,
  coverage: Coverage = policy,
  nowMs = trust.nowMs
) =>
  verifyTelemetry({ ...trust, nowMs }, evidence, coverage, {
    leasePresent: false,
    telemetry,
    restart,
  }).status;

test("only an exact, settled copy matches on either side of a takeover", () => {
  const reversed = {
    ...before,
    counts: { ...before.counts, ranges: 1 },
    ranges: [{ ...range, first: lost + quarter }],
  };
  assert.equal(verify(source(reversed, full), reversed, full), "hold");
  const original = source(before, full);
  const recovered = source(after);
  assert.equal(verify(original, before, full), "evidence_matches");
  assert.equal(verify(recovered, after), "evidence_matches");
  assert.equal(verify(original, after), "hold");
  assert.equal(verify(recovered, before, full), "hold");
  assert.equal(verify(source(inside), inside), "hold");
  assert.equal(verify(recovered, inside), "hold");
  assert.equal(verify(source(after, full), after, full), "hold");
  assert.equal(verify(source(before), before), "hold");
  const extraHole = intervals(lost + quarter);
  assert.equal(verify(source(after, extraHole), after, extraHole), "hold");
});

test("both the independent pin and version 2 are mandatory, even without a loss", () => {
  const legacy = signed(telemetryMessage(cutoff, base, full));
  const current = source(before, full);
  const plain = { leasePresent: false, telemetry: full };
  assert.equal(
    verifyTelemetry(trust, legacy, base, plain).status,
    "evidence_matches"
  );
  assert.equal(verifyTelemetry(trust, legacy, policy, plain).status, "hold");
  assert.equal(verifyTelemetry(trust, current, policy, plain).status, "hold");
  assert.equal(verify(legacy, before, full, base), "hold");
  assert.equal(verify(current, before, full, base), "hold");
  assert.equal(
    verify(current, before, full, { ...policy, restartFrom: first }),
    "hold"
  );
  assert.throws(
    () => telemetryMessage(cutoff, policy, full),
    /Invalid telemetry snapshot/u
  );
  assert.throws(
    () => telemetryMessage(cutoff, base, full, before),
    /Invalid telemetry snapshot/u
  );
  const wrongVersion = signed(
    cutoffMessage("telemetry", cutoff, {
      version: 1,
      coverage: { firstBucket: first, intervalDays: 31, restartFrom: lost },
      telemetry: full,
      restart: before,
    })
  );
  assert.equal(verify(wrongVersion, before, full), "hold");
  const manual = (restart: Restart, restartFrom = lost) =>
    signed(
      cutoffMessage("telemetry", cutoff, {
        version: 2,
        coverage: { firstBucket: first, intervalDays: 31, restartFrom },
        telemetry: gap,
        restart,
      })
    );
  assert.equal(verify(manual(after, first), after), "hold");
  const partial = { ...after, counts: { ...counts, admissions: 0 } };
  assert.equal(verify(manual(partial), partial), "hold");
});

test("released weeks still require their own complete projection", () => {
  const required = { ...policy, toolWeeks: true } as const;
  const tools = { ...gap, toolWeeks: { count: 0, rows: [] } };
  const evidence = source(after, tools, required);
  assert.equal(verify(evidence, after, tools, required), "evidence_matches");
  assert.equal(verify(evidence, after, gap, required), "hold");
  assert.equal(verify(evidence, after, tools), "hold");
  assert.equal(verify(source(after), after, gap, required), "hold");
});

test("the entire projection is bound even if only a row digest differs", () => {
  const evidence = source(after);
  for (const change of [
    { writer: { ...writer, digest: other } },
    { cursor: { ...cursor, digest: other } },
    { ranges: [{ ...range, digest: other }] },
    { losses: [{ ...loss, digest: other }] },
    { admissions: [{ ...admission, digest: other }] },
  ]) {
    assert.equal(verify(evidence, { ...after, ...change }), "hold");
  }
  for (const field of ["ranges", "losses", "admissions"]) {
    const partial = { ...after, counts: { ...counts, [field]: 0 } };
    assert.throws(() => source(partial), /Invalid telemetry snapshot/u);
    assert.equal(verify(evidence, partial), "hold");
  }
});

test("a signature cannot clear contradictory writer, boundary or receipt evidence", () => {
  for (const change of [
    { writer: { ...writer, poolHash: other } },
    { writer: { ...writer, generation: 3 } },
    { cursor: { ...cursor, first } },
    { cursor: { ...cursor, next: lost } },
    { cursor: { ...cursor, next: end + quarter } },
    {
      ranges: [{ ...range, generation: 3 }],
      losses: [{ ...loss, generation: 3 }],
    },
    { ranges: [{ ...range, first }] },
    { ranges: [{ ...range, through: end }] },
    { ranges: [{ ...range, through: lost + quarter }] },
    { losses: [{ ...loss, bucket: first }] },
    { losses: [{ ...loss, generation: 1 }] },
    { ranges: [{ ...range, finalizedAt: end + 1 }] },
    { ranges: [{ ...range, finalizedAt: lost + quarter - 1 }] },
    { admissions: [{ ...admission, key: other }] },
    { admissions: [{ ...admission, bucket: first }] },
    { admissions: [], counts: { ...counts, admissions: 0 } },
    { losses: [loss, loss], counts: { ...counts, losses: 2 } },
    { ranges: [range, range], counts: { ...counts, ranges: 2 } },
  ]) {
    const data = { ...after, ...change };
    assert.equal(verify(source(data), data), "hold");
  }
  const noReceipt = {
    ...gap,
    deliveries: [],
    counts: { ...gap.counts, attempts: 0 },
  };
  assert.equal(verify(source(after, noReceipt), after, noReceipt), "hold");
});

test("range coverage follows the retained suffix, never an expired receipt", () => {
  const start = end - 31 * day;
  const coverage = {
    ...policy,
    firstBucket: start - quarter,
    restartFrom: start - quarter,
  };
  const telemetry = {
    ...intervals(
      ...Array.from(
        { length: 31 * 96 - 1 },
        (_, i) => start + (i + 1) * quarter
      )
    ),
    deliveries: [],
    counts: { attempts: 0, seals: 31 * 96 - 1, rates: 0, outbox: 0 },
  };
  const retained = {
    ...after,
    cursor: { ...cursor, first: start - quarter },
    counts: { ...counts, admissions: 0 },
    admissions: [],
    ranges: [
      {
        ...range,
        first: start - quarter,
        through: start,
        finalizedAt: start + quarter,
      },
    ],
    losses: [{ ...loss, bucket: start }],
  };
  const point = { ...cutoff, capturedAtMs: end };
  const check = (restart: Restart, now = end) =>
    verify(
      signed(telemetryMessage(point, coverage, telemetry, restart)),
      restart,
      telemetry,
      coverage,
      now
    );
  assert.equal(check(retained), "evidence_matches");
  assert.equal(check(retained, end + 1), "hold");
  assert.equal(
    check({
      ...retained,
      ranges: [
        {
          ...range,
          first: start - quarter,
          through: start,
          finalizedAt: start - quarter + 30 * day + 1,
        },
      ],
    }),
    "hold"
  );
});

test("neighboring takeovers need disjoint ranges in increasing generation order", () => {
  const last = lost + quarter;
  const data = {
    ...after,
    counts: { ...counts, ranges: 2, losses: 2 },
    ranges: [
      { ...range, generation: 1 },
      { ...range, first: last, through: last, finalizedAt: end },
    ],
    losses: [
      { ...loss, generation: 1 },
      { ...loss, bucket: last },
    ],
  };
  const remaining = intervals(first);
  assert.equal(
    verify(source(data, remaining), data, remaining),
    "evidence_matches"
  );
  for (const invalid of [
    {
      ...data,
      losses: [{ ...loss, bucket: last, generation: 1 }, loss],
    },
    {
      ...data,
      ranges: [
        range,
        { ...range, first: last, through: last, finalizedAt: end },
      ],
      losses: [loss, { ...loss, bucket: last }],
    },
    {
      ...data,
      counts: { ...data.counts, losses: 3 },
      losses: [{ ...loss, generation: 1 }, loss, { ...loss, bucket: last }],
      ranges: [
        { ...range, generation: 1 },
        { ...range, through: last, finalizedAt: end },
      ],
    },
  ]) {
    assert.equal(
      verify(source(invalid, remaining), invalid, remaining),
      "hold"
    );
  }
  const overlap = intervals(first, lost);
  assert.equal(verify(source(after, overlap), after, overlap), "hold");
});

test("a start before coverage or beyond the cursor holds", () => {
  for (const restartFrom of [first - quarter, end + quarter]) {
    const coverage = { ...policy, restartFrom };
    const data = { ...before, cursor: { ...cursor, first: restartFrom } };
    const empty = {
      ...full,
      deliveries: [],
      counts: { ...full.counts, attempts: 0 },
    };
    const state = {
      ...data,
      counts: { ...data.counts, admissions: 0 },
      admissions: [],
    };
    assert.equal(
      verify(source(state, empty, coverage), state, empty, coverage),
      "hold"
    );
  }
});

test("only the empty initial cursor can point to the next whole quarter", () => {
  const firstTracked = end + quarter;
  const coverage = { ...policy, restartFrom: firstTracked };
  const state = {
    ...before,
    cursor: { ...cursor, first: firstTracked, next: firstTracked },
    counts: { ...before.counts, admissions: 0 },
    admissions: [],
  };
  const compare = (data: Restart, telemetry = full, rules = coverage) =>
    verify(source(data, telemetry, rules), data, telemetry, rules);
  assert.equal(compare(state), "evidence_matches");
  assert.equal(compare(state, gap), "hold");
  assert.equal(compare({ ...before, cursor: state.cursor }), "hold");
  assert.equal(compare({ ...after, cursor: state.cursor }), "hold");
  const future = firstTracked + quarter;
  assert.equal(
    compare(
      { ...state, cursor: { ...cursor, first: future, next: future } },
      full,
      { ...coverage, restartFrom: future }
    ),
    "hold"
  );
});
