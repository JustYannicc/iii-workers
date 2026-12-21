import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";

import { test } from "vitest";

import {
  telemetryMessage,
  telemetryScope,
  verifyTelemetry,
} from "../src/telemetry.ts";

test("both telemetry projections hash the entire interval row", () => {
  for (const name of ["telemetry", "telemetry-with-tools"]) {
    const sql = readFileSync(
      new URL(`../examples/${name}.sql`, import.meta.url),
      "utf-8"
    );
    assert.ok(
      sql
        .replaceAll(/\s+/gu, " ")
        .includes(
          `seals AS ( SELECT bucket, encode(sha256(convert_to(to_jsonb(i)::text, 'UTF8')), 'hex') AS digest FROM :"usage_schema".ledger_intervals AS i )`
        ),
      name
    );
  }
});

const issuer = generateKeyPairSync("ed25519");
const midnight = Date.UTC(2026, 0, 12);
const quarter = 900_000;
const final = midnight - quarter;
const previous = final - quarter;
const coverage = {
  pool: "synthetic",
  firstBucket: previous,
  intervalDays: 181,
};
const cutoff = {
  scope: telemetryScope(coverage.pool),
  cutoffId: "a".repeat(64),
  fencedAtMs: midnight,
  capturedAtMs: midnight + 1,
};
const trust = {
  domain: "telemetry",
  scope: cutoff.scope,
  cutoffId: cutoff.cutoffId,
  nowMs: cutoff.capturedAtMs,
  maxAgeMs: quarter,
  publicKey: issuer.publicKey
    .export({ type: "spki", format: "der" })
    .toString("hex"),
} as const;

// PostgreSQL JSONB text for the last two UTC quarters. Only the optional
// field changes, even when the restored copy puts it on the wrong quarter.
const snapshot = (certified: number | undefined) => ({
  counts: { attempts: 0, outbox: 0, seals: 2, rates: 0 },
  deliveries: [],
  rates: [],
  seals: [previous, final].map((bucket) => {
    const flag = bucket === certified ? ', "poolDaySafe": true' : "";
    const row = `{"cells": [], "bucket": ${bucket}, "certificate": {"cells": [], "teams": [], "bucket": ${bucket}, "poolSafe": false, "segments": false${flag}}}`;
    return { bucket, digest: createHash("sha256").update(row).digest("hex") };
  }),
});

const verifyCopy = (source: number | undefined, copy: number | undefined) => {
  const message = telemetryMessage(cutoff, coverage, snapshot(source));
  const signature = sign(
    null,
    Buffer.from(message),
    issuer.privateKey
  ).toString("hex");
  return verifyTelemetry(trust, { message, signature }, coverage, {
    leasePresent: false,
    telemetry: snapshot(copy),
  });
};

test("identical copies match with and without a day certificate", () => {
  for (const source of [undefined, final]) {
    assert.deepEqual(verifyCopy(source, source), {
      status: "evidence_matches",
    });
  }
});

test.each([
  ["adding", undefined, final],
  ["removing", final, undefined],
  ["moving", final, previous],
] as const)("%s the day certificate holds restore", (_, source, copy) => {
  assert.deepEqual(verifyCopy(source, copy), {
    status: "hold",
    reasons: ["seal_changed"],
  });
});
