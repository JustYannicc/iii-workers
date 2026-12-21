import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";

import { test } from "vitest";

import {
  telemetryMessage,
  telemetryScope,
  verifyTelemetry,
} from "../src/telemetry.ts";
import type { Restart } from "../src/telemetry.ts";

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
