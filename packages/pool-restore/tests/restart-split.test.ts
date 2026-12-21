import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";

import { test } from "vitest";

import {
  compareManagedUsage,
  telemetryMessage,
  telemetryScope,
  verifyTelemetry,
} from "../src/telemetry.ts";
import type { Restart, Telemetry } from "../src/telemetry.ts";

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const quarter = 900_000;
const first = Date.UTC(2026, 0, 1);
const end = first + 4 * quarter;
const pool = "synthetic";
const coverage = {
  pool,
  firstBucket: first,
  restartFrom: first,
  intervalDays: 31,
};
const cutoff = {
  scope: telemetryScope(pool),
  cutoffId: "c".repeat(64),
  fencedAtMs: end,
  capturedAtMs: end + 1,
};
const trust = {
  domain: "telemetry",
  scope: cutoff.scope,
  cutoffId: cutoff.cutoffId,
  nowMs: end + 2,
  maxAgeMs: 1000,
  publicKey: publicKey.export({ type: "spki", format: "der" }).toString("hex"),
} as const;
const digest = "a".repeat(64);
const prefix = {
  first,
  through: first + quarter,
  finalizedAt: first + 2 * quarter,
  generation: 2,
  opening: false,
  digest,
};
const opening = {
  first: first + 2 * quarter,
  through: first + 2 * quarter,
  finalizedAt: end,
  generation: 2,
  opening: true,
  digest,
};
type Ranges = Restart["ranges"];

// Keep receipts, counts and full coverage consistent even for bad splits.
// Only the shape of the takeover or the link to a slot should refuse them.
const snapshot = (ranges: Ranges) => {
  const losses: Restart["losses"] = ranges.flatMap(
    ({ first: from, through, generation, opening: part }) =>
      Array.from({ length: (through - from) / quarter + 1 }, (_, i) => {
        const row = { bucket: from + i * quarter, generation, digest };
        return part === undefined ? row : { ...row, opening: part };
      })
  );
  const seals = [];
  for (let bucket = first; bucket < end; bucket += quarter) {
    if (!losses.some((row) => row.bucket === bucket)) {
      seals.push({ bucket, digest });
    }
  }
  const restart: Restart = {
    counts: {
      writers: 1,
      cursors: 1,
      admissions: 0,
      ranges: ranges.length,
      losses: losses.length,
    },
    cursor: { generation: 3, first, next: end, digest },
    writer: {
      generation: 3,
      poolHash: createHash("sha256").update(pool).digest("hex"),
      digest,
    },
    ranges,
    losses,
    admissions: [],
  };
  return {
    leasePresent: false,
    restart,
    telemetry: {
      counts: { attempts: 0, outbox: 0, seals: seals.length, rates: 0 },
      seals,
      deliveries: [],
      rates: [],
    },
  };
};

const check = ({ restart, telemetry }: ReturnType<typeof snapshot>) => {
  const message = telemetryMessage(cutoff, coverage, telemetry, restart);
  const signature = sign(null, Buffer.from(message), privateKey).toString(
    "hex"
  );
  return verifyTelemetry(trust, { message, signature }, coverage, {
    leasePresent: false,
    restart,
    telemetry,
  }).status;
};

test("only a closed prefix followed immediately by one opening slot can share a generation", () => {
  const single = {
    generation: 2,
    first,
    through: opening.through,
    finalizedAt: end,
    digest,
  };
  for (const valid of [
    [single],
    [opening],
    [prefix, opening],
    [
      prefix,
      opening,
      {
        ...opening,
        generation: 3,
        first: end - quarter,
        through: end - quarter,
      },
    ],
  ]) {
    assert.equal(check(snapshot(valid)), "evidence_matches");
  }
  for (const invalid of [
    [prefix],
    [{ ...prefix, finalizedAt: null }, opening],
    [prefix, { ...opening, finalizedAt: null }],
    [prefix, { ...opening, first: end - quarter, through: end - quarter }],
    [prefix, { ...opening, through: end - quarter }],
    [prefix, { ...opening, generation: 3 }],
    [prefix, { ...opening, opening: false }],
    [{ ...prefix, opening: true }, opening],
    [opening, { ...opening, first: end - quarter, through: end - quarter }],
    [
      prefix,
      opening,
      { ...opening, first: end - quarter, through: end - quarter },
    ],
    [{ ...single, through: prefix.through }, opening],
    [{ ...single, through: prefix.through, generation: 1 }, opening],
    [
      opening,
      {
        ...opening,
        generation: 1,
        first: end - quarter,
        through: end - quarter,
      },
    ],
  ]) {
    assert.equal(check(snapshot(invalid)), "hold");
  }
});

test("a loss cannot use an admission quarter's generation to switch ranges", () => {
  const data = snapshot([prefix, opening]);
  const { restart } = data;
  for (const index of [0, 2]) {
    const losses = restart.losses.map((row, i) =>
      i === index ? { ...row, opening: row.opening === false } : row
    );
    assert.equal(check({ ...data, restart: { ...restart, losses } }), "hold");
  }
});

const pending = {
  ...opening,
  first: end,
  through: end,
  finalizedAt: null,
};
const reserved = snapshot([pending]);
const current = {
  ...reserved.restart,
  cursor: { ...reserved.restart.cursor, next: end + quarter },
};
const captureReason = (
  restart: Restart,
  telemetry: Telemetry = reserved.telemetry,
  mode: "capture" | "managed" = "capture"
) => {
  const message = telemetryMessage(cutoff, coverage, telemetry, restart);
  const signature = sign(null, Buffer.from(message), privateKey).toString(
    "hex"
  );
  const result = compareManagedUsage(
    trust,
    { message, signature },
    coverage,
    { leasePresent: true, restart, telemetry },
    mode
  );
  assert.equal(result.status, "hold");
  return result.reasons;
};

test("only capture distinguishes a paired pending opening before and just after the boundary", () => {
  const previous = snapshot([
    { ...pending, first: end - quarter, through: end - quarter },
  ]);
  for (const [restart, telemetry] of [
    [current, reserved.telemetry],
    [previous.restart, previous.telemetry],
  ] as const) {
    assert.deepEqual(captureReason(restart, telemetry), [
      "pending_opening_loss",
    ]);
    assert.deepEqual(captureReason(restart, telemetry, "managed"), [
      "invalid_snapshot",
    ]);
    assert.equal(check({ ...reserved, restart, telemetry }), "hold");
  }
});

test("a pending opening cannot hide a missing prior seal", () => {
  const { telemetry } = reserved;
  const seals = telemetry.seals.slice(1);
  assert.deepEqual(
    captureReason(current, {
      ...telemetry,
      seals,
      counts: { ...telemetry.counts, seals: seals.length },
    }),
    ["invalid_snapshot"]
  );
});

test("a pending opening with a deleted loss is invalid", () => {
  assert.deepEqual(
    captureReason({
      ...current,
      losses: [],
      counts: { ...current.counts, losses: 0 },
    }),
    ["invalid_snapshot"]
  );
});

test("a pending opening with a cursor one quarter off is invalid", () => {
  assert.deepEqual(captureReason(reserved.restart), ["invalid_snapshot"]);
});

test("two pending opening quarters are invalid even with both loss rows", () => {
  const both = snapshot([
    { ...pending, generation: 1, first: end - quarter, through: end - quarter },
    pending,
  ]);
  assert.deepEqual(
    captureReason(
      {
        ...both.restart,
        cursor: current.cursor,
      },
      both.telemetry
    ),
    ["invalid_snapshot"]
  );
});

test("a pending opening cannot hide a mismatched receipt or an unfinished prefix", () => {
  const withAdmission = {
    ...current,
    admissions: [{ key: digest, bucket: end, digest }],
    counts: { ...current.counts, admissions: 1 },
  };
  assert.deepEqual(captureReason(withAdmission), ["invalid_snapshot"]);
  const split = snapshot([
    { ...prefix, through: end - quarter, finalizedAt: null },
    pending,
  ]);
  assert.deepEqual(
    captureReason(
      { ...split.restart, cursor: current.cursor },
      split.telemetry
    ),
    ["invalid_snapshot"]
  );
});
