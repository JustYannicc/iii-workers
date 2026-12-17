import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";

import { Schema } from "effect";
import { test } from "vitest";

import { cutoffMessage } from "../src/index.ts";
import type { Domain } from "../src/index.ts";
import {
  TelemetryResult,
  telemetryMessage,
  telemetryScope,
  verifyTelemetry,
} from "../src/telemetry.ts";

const issuer = generateKeyPairSync("ed25519");
const day = 86_400_000;
const quarter = 900_000;
const first = 100 * day;
const policy = { firstBucket: first, intervalDays: 181 };
const coverage = { pool: "synthetic", ...policy };
const cutoff = {
  scope: telemetryScope(coverage.pool),
  cutoffId: "b".repeat(64),
  fencedAtMs: first + 2 * quarter,
  capturedAtMs: first + 2 * quarter + 1,
};
const trust = {
  domain: "telemetry",
  scope: cutoff.scope,
  cutoffId: cutoff.cutoffId,
  nowMs: cutoff.capturedAtMs + 100,
  maxAgeMs: day,
  publicKey: issuer.publicKey
    .export({ type: "spki", format: "der" })
    .toString("hex"),
} as const;
const digest = "e".repeat(64);
const other = "f".repeat(64);
const entry = { key: "c".repeat(64), bucket: first, state: "recorded", digest };
const interval = { bucket: first, digest };
const next = { bucket: first + quarter, digest: other };
const counts = { attempts: 1, outbox: 0, seals: 2, rates: 1 };
const telemetry = {
  counts,
  deliveries: [entry],
  seals: [interval, next],
  rates: [{ retrieved: first, digest }],
};
const restored = { telemetry, leasePresent: false };
const attest = (
  data: Schema.Json = telemetry,
  domain: Domain = "telemetry",
  point = cutoff
) => {
  const message = cutoffMessage(domain, point, {
    version: 1,
    coverage: policy,
    telemetry: data,
  });
  return {
    message,
    signature: sign(null, Buffer.from(message), issuer.privateKey).toString(
      "hex"
    ),
  };
};
const signed = attest();
const check = (data: Schema.Json) =>
  verifyTelemetry(trust, signed, coverage, {
    telemetry: data,
    leasePresent: false,
  });

test("a complete isolated snapshot matches only the pinned cutoff", () => {
  assert.equal(
    telemetryMessage(cutoff, coverage, {
      ...telemetry,
      deliveries: [{ ...entry, state: "recorded" }],
    }),
    signed.message
  );
  assert.deepEqual(check(telemetry), { status: "evidence_matches" });
  const old = attest(telemetry, "telemetry", {
    ...cutoff,
    cutoffId: "9".repeat(64),
  });
  for (const evidence of [
    old,
    attest(telemetry, "access"),
    { ...signed, message: signed.message.replace(digest, other) },
  ]) {
    assert.deepEqual(verifyTelemetry(trust, evidence, coverage, restored), {
      status: "hold",
      reasons: ["untrusted_cutoff"],
    });
  }
  for (const pins of [
    { ...trust, scope: other },
    { ...trust, nowMs: trust.nowMs + day },
    { ...trust, cutoffId: "" },
  ]) {
    assert.equal(
      verifyTelemetry(pins, signed, coverage, restored).status,
      "hold"
    );
  }
  assert.equal(
    verifyTelemetry(
      trust,
      signed,
      { ...coverage, firstBucket: next.bucket },
      restored
    ).status,
    "hold"
  );
  assert.deepEqual(
    verifyTelemetry(trust, signed, coverage, {
      ...restored,
      leasePresent: true,
    }),
    { status: "hold", reasons: ["lease_present"] }
  );
});

test("signed retention must match the independently configured interval days", () => {
  // Both durations cover all the same quarters. Only the signed policy differs.
  const source = {
    ...telemetry,
    deliveries: [{ ...entry, state: "recorded" as const }],
  };
  for (const intervalDays of [181, 182]) {
    const message = telemetryMessage(
      cutoff,
      { ...coverage, intervalDays },
      source
    );
    const evidence = {
      message,
      signature: sign(null, Buffer.from(message), issuer.privateKey).toString(
        "hex"
      ),
    };
    for (const requiredDays of [181, 182]) {
      const required = { ...coverage, intervalDays: requiredDays };
      assert.deepEqual(
        verifyTelemetry(trust, evidence, required, restored),
        intervalDays === requiredDays
          ? { status: "evidence_matches" }
          : { status: "hold", reasons: ["untrusted_cutoff"] },
        `signed ${intervalDays} days, required ${requiredDays} days`
      );
    }
  }
});

test("malformed, duplicate, unordered and incomplete evidence holds even when signed", () => {
  for (const data of [
    { ...telemetry, deliveries: [entry, entry] },
    { ...telemetry, seals: [next, interval] },
    {
      ...telemetry,
      deliveries: [{ ...entry, actor: "synthetic-private-marker" }],
    },
    { ...telemetry, seals: [{ ...interval, bucket: first + 1 }, next] },
    { ...telemetry, rates: [{ retrieved: first, digest: "bad" }] },
    { deliveries: [entry], seals: [interval, next] },
  ]) {
    assert.deepEqual(check(data), {
      status: "hold",
      reasons: ["invalid_snapshot"],
    });
    assert.deepEqual(verifyTelemetry(trust, attest(data), coverage, restored), {
      status: "hold",
      reasons: ["invalid_snapshot"],
    });
  }
  const gap = { ...telemetry, counts: { ...counts, seals: 1 }, seals: [next] };
  assert.deepEqual(
    verifyTelemetry(trust, attest(gap), coverage, {
      ...restored,
      telemetry: gap,
    }),
    { status: "hold", reasons: ["coverage_gap"] }
  );
});

test("loss, mutation and unexpected records are separate issues without record details", () => {
  const result = check({
    counts: { ...counts, attempts: 2, seals: 1, rates: 0 },
    deliveries: [
      { ...entry, digest: other },
      { ...entry, key: other },
    ],
    seals: [{ ...next, digest }],
    rates: [],
  });
  assert.deepEqual(result, {
    status: "hold",
    reasons: [
      "delivery_changed",
      "delivery_extra",
      "rates_changed",
      "seal_changed",
      "seal_missing",
    ],
  });
  assert.ok(Schema.is(TelemetryResult)(result));
  assert.deepEqual(
    check({ ...telemetry, counts: { ...counts, attempts: 0 }, deliveries: [] }),
    {
      status: "hold",
      reasons: ["delivery_missing"],
    }
  );
  for (const state of ["ready", "pending"]) {
    const outstanding = {
      ...telemetry,
      counts: { ...counts, attempts: 0, outbox: 1 },
      deliveries: [{ ...entry, state }],
    };
    assert.deepEqual(
      verifyTelemetry(trust, attest(outstanding), coverage, {
        ...restored,
        telemetry: outstanding,
      }),
      { status: "hold", reasons: ["unresolved_delivery"] }
    );
  }
});

test("a missing receipt is eligible for expiry only past thirty days and never proves recovery", () => {
  const absent = {
    ...restored,
    telemetry: {
      ...telemetry,
      counts: { ...counts, attempts: 0 },
      deliveries: [],
    },
  };
  const boundary = { ...trust, nowMs: first + 30 * day, maxAgeMs: 31 * day };
  const later = { ...boundary, nowMs: boundary.nowMs + 1 };
  assert.deepEqual(verifyTelemetry(boundary, signed, coverage, absent), {
    status: "hold",
    reasons: ["delivery_missing"],
  });
  assert.deepEqual(verifyTelemetry(later, signed, coverage, absent), {
    status: "hold",
    reasons: ["expired_missing"],
  });
  assert.deepEqual(verifyTelemetry(later, signed, coverage, restored), {
    status: "hold",
    reasons: ["retention_due"],
  });
  const incomplete = {
    ...telemetry,
    counts: { ...counts, attempts: 0, outbox: 1 },
    deliveries: [{ ...entry, state: "pending" }],
  };
  assert.deepEqual(
    verifyTelemetry(later, attest(incomplete), coverage, absent),
    { status: "hold", reasons: ["expired_missing", "expired_pending"] }
  );
});
test("an unrelated issuer, an unavailable reader or a missing lease check holds", () => {
  const publicKey = generateKeyPairSync("ed25519")
    .publicKey.export({ type: "spki", format: "der" })
    .toString("hex");
  assert.deepEqual(
    verifyTelemetry({ ...trust, publicKey }, signed, coverage, restored),
    { status: "hold", reasons: ["untrusted_cutoff"] }
  );
  for (const value of [
    null,
    { telemetry },
    { telemetry, leasePresent: false, private: "synthetic-private-marker" },
  ]) {
    assert.deepEqual(verifyTelemetry(trust, signed, coverage, value), {
      status: "hold",
      reasons: ["invalid_snapshot"],
    });
  }
  assert.throws(
    () =>
      telemetryMessage(cutoff, coverage, {
        ...telemetry,
        deliveries: [],
        rates: [{ retrieved: cutoff.capturedAtMs, digest }],
      }),
    /Invalid telemetry snapshot/u
  );
});
test("loss of the last rate preceding retention stays distinct from normal expiry", () => {
  const old = { retrieved: first - 2, digest };
  const preceding = { retrieved: first - 1, digest: other };
  const data = {
    ...telemetry,
    counts: { ...counts, rates: 3 },
    rates: [old, preceding, ...telemetry.rates],
  };
  const issued = attest(data);
  const then = { ...trust, nowMs: first + 181 * day, maxAgeMs: 182 * day };
  const state = {
    ...restored,
    telemetry: {
      ...telemetry,
      counts: { ...counts, attempts: 0, rates: 2 },
      deliveries: [],
      rates: [preceding, ...telemetry.rates],
    },
  };
  assert.deepEqual(verifyTelemetry(then, issued, coverage, state), {
    status: "hold",
    reasons: ["expired_missing"],
  });
  assert.deepEqual(
    verifyTelemetry(then, issued, coverage, {
      ...state,
      telemetry: {
        ...state.telemetry,
        counts: { ...state.telemetry.counts, rates: 1 },
        rates: telemetry.rates,
      },
    }),
    { status: "hold", reasons: ["expired_missing", "rates_changed"] }
  );
  assert.deepEqual(
    verifyTelemetry(then, issued, coverage, {
      ...state,
      telemetry: {
        ...state.telemetry,
        counts: { ...state.telemetry.counts, seals: 0 },
        seals: [],
      },
    }),
    { status: "hold", reasons: ["expired_missing", "seal_missing"] }
  );
});

test("independent pool configuration and table counts bind the source and restore", () => {
  const wrongPool = { ...coverage, pool: "different" };
  const partial = { ...telemetry, deliveries: [] };
  const source = {
    ...telemetry,
    deliveries: [{ ...entry, state: "recorded" as const }],
  };
  assert.throws(
    () => telemetryMessage(cutoff, wrongPool, source),
    /Invalid telemetry snapshot/u
  );
  assert.throws(
    () => telemetryMessage(cutoff, coverage, partial),
    /Invalid telemetry snapshot/u
  );
  assert.throws(() => telemetryScope(" "), /Invalid telemetry scope/u);
  assert.deepEqual(verifyTelemetry(trust, signed, wrongPool, restored), {
    status: "hold",
    reasons: ["untrusted_cutoff"],
  });
  assert.deepEqual(check(partial), {
    status: "hold",
    reasons: ["invalid_snapshot"],
  });
  assert.ok(!signed.message.includes(coverage.pool));
});
