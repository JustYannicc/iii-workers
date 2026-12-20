import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";

import { test } from "vitest";

import { cutoffMessage } from "../src/index.ts";
import {
  telemetryMessage,
  telemetryScope,
  verifyTelemetry,
} from "../src/telemetry.ts";

const issuer = generateKeyPairSync("ed25519");
const day = 86_400_000;
const quarter = 900_000;
const end = Date.UTC(2026, 0, 12);
const firstBucket = end - quarter;
const policy = { firstBucket, intervalDays: 366 };
const base = { pool: "synthetic", ...policy };
const required = { ...base, toolWeeks: true } as const;
const cutoff = {
  scope: telemetryScope(base.pool),
  cutoffId: "a".repeat(64),
  fencedAtMs: end + 14 * day,
  capturedAtMs: end + 14 * day + 1,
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
const row = { week: "2026-01-05", recordedAt: end, digest };
const later = { ...row, week: "2026-01-19", recordedAt: cutoff.fencedAtMs };
const seals = Array.from(
  { length: (cutoff.fencedAtMs - firstBucket) / quarter },
  (_, i) => ({ bucket: firstBucket + i * quarter, digest })
);
const plain = {
  counts: { attempts: 0, outbox: 0, seals: seals.length, rates: 0 },
  deliveries: [],
  seals,
  rates: [],
};
const weeks = (...rows: (typeof row)[]) => ({
  ...plain,
  toolWeeks: { count: rows.length, rows },
});
const signed = (message: string) => ({
  message,
  signature: sign(null, Buffer.from(message), issuer.privateKey).toString(
    "hex"
  ),
});
const snapshot = (telemetry: typeof plain) => ({
  leasePresent: false,
  telemetry,
});
const evidence = signed(telemetryMessage(cutoff, required, weeks(row, later)));
const check = (telemetry: typeof plain, nowMs = trust.nowMs) =>
  verifyTelemetry({ ...trust, nowMs }, evidence, required, snapshot(telemetry));

test("the independent selection requires both projections even with no released weeks", () => {
  const original = signed(telemetryMessage(cutoff, base, plain));
  const empty = signed(telemetryMessage(cutoff, required, weeks()));
  assert.deepEqual(verifyTelemetry(trust, empty, required, snapshot(weeks())), {
    status: "evidence_matches",
  });
  assert.equal(
    verifyTelemetry(trust, original, required, snapshot(plain)).status,
    "hold"
  );
  assert.equal(
    verifyTelemetry(trust, original, required, snapshot(weeks())).status,
    "hold"
  );
  assert.equal(
    verifyTelemetry(trust, empty, base, snapshot(weeks())).status,
    "hold"
  );
  assert.equal(check(plain).status, "hold");
  assert.throws(
    () => telemetryMessage(cutoff, required, plain),
    /Invalid telemetry snapshot/u
  );
  assert.throws(
    () => telemetryMessage(cutoff, base, weeks()),
    /Invalid telemetry snapshot/u
  );
});

test("unpublished weeks may be absent and every released report must match", () => {
  assert.deepEqual(check(weeks(row, later)), { status: "evidence_matches" });
  assert.deepEqual(check(weeks(later)), {
    status: "hold",
    reasons: ["week_missing"],
  });
  const middle = { ...row, week: "2026-01-12", recordedAt: end + 7 * day };
  assert.deepEqual(check(weeks(row, middle, later)), {
    status: "hold",
    reasons: ["week_extra"],
  });
  for (const changed of [
    { ...row, digest: "b".repeat(64) },
    { ...row, recordedAt: end + 1 },
  ]) {
    assert.deepEqual(check(weeks(changed, later)), {
      status: "hold",
      reasons: ["week_changed"],
    });
  }
});

test("expiry changes the hold reason only after 181 days from the next UTC Monday", () => {
  const boundary = end + 181 * day;
  assert.deepEqual(check(weeks(later), boundary), {
    status: "hold",
    reasons: ["week_missing"],
  });
  assert.deepEqual(check(weeks(later), boundary + 1), {
    status: "hold",
    reasons: ["expired_missing"],
  });
  assert.equal(
    check(weeks({ ...row, digest: "b".repeat(64) }, later), boundary + 1)
      .status,
    "hold"
  );
});

test("incomplete, malformed or out-of-scope releases hold even when signed", () => {
  for (const data of [
    { ...plain, toolWeeks: { count: 1, rows: [] } },
    weeks(row, row),
    weeks(later, row),
    weeks({ ...row, week: "2026-01-06" }),
    weeks({ ...row, week: "2026-02-30" }),
    weeks({ ...row, week: "2025-12-29" }),
    weeks({ ...row, recordedAt: end - 1 }),
    weeks({ ...row, recordedAt: cutoff.fencedAtMs + 1 }),
    weeks({ ...row, digest: "wrong" }),
    weeks({ ...row, week: "2026-01-26", recordedAt: cutoff.fencedAtMs }),
    {
      ...plain,
      toolWeeks: { count: 1, rows: [{ ...row, payload: "private" }] },
    },
  ]) {
    assert.throws(
      () => telemetryMessage(cutoff, required, data),
      /Invalid telemetry snapshot/u
    );
    const bad = signed(
      cutoffMessage("telemetry", cutoff, {
        version: 1,
        coverage: policy,
        telemetry: data,
      })
    );
    assert.equal(
      verifyTelemetry(trust, bad, required, snapshot(data)).status,
      "hold"
    );
    assert.deepEqual(check(data), {
      status: "hold",
      reasons: ["invalid_snapshot"],
    });
  }
});
