import { createHash } from "node:crypto";

import { Option, Schema } from "effect";

import { canonical } from "./canonical.ts";
import { cutoffMessage, openCutoff } from "./index.ts";
import type { Cutoff, Evidence, Trust } from "./index.ts";
import { completeRestart, restartState } from "./restart.ts";
import {
  configuration,
  cutoffPayload,
  poolName,
  restored,
} from "./telemetry-shape.ts";
import type {
  Coverage,
  Restart,
  Telemetry,
  policy,
} from "./telemetry-shape.ts";
import { compareWeeks, validWeeks, weekReasons } from "./tool-weeks.ts";

const day = 86_400_000;
const quarter = 900_000;

/** Derive the scope from the independently configured pool name. */
export const telemetryScope = (pool: string) => {
  if (!Schema.is(poolName)(pool)) {
    throw new Error("Invalid telemetry scope");
  }
  return createHash("sha256")
    .update(canonical(["pool-restore/telemetry", pool]))
    .digest("hex");
};

const reason = Schema.Literals([
  ...weekReasons,
  "untrusted_cutoff",
  "invalid_snapshot",
  "pending_opening_loss",
  "lease_present",
  "delivery_missing",
  "delivery_changed",
  "delivery_extra",
  "seal_missing",
  "seal_changed",
  "seal_extra",
  "coverage_gap",
  "rates_changed",
  "unresolved_delivery",
  "expired_pending",
  "expired_missing",
  "retention_due",
]);
type Reason = typeof reason.Type;
const resultSchema = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("hold"),
    reasons: Schema.Array(reason).check(Schema.isMinLength(1)),
  }),
  Schema.Struct({ status: Schema.Literal("evidence_matches") }),
]);
export type TelemetryResult = typeof resultSchema.Type;
const hold = (why: Reason): TelemetryResult => ({
  status: "hold",
  reasons: [why],
});

const decodePayload = Schema.decodeUnknownOption(cutoffPayload, {
  onExcessProperty: "error",
});
const decodeRestored = Schema.decodeUnknownOption(restored, {
  onExcessProperty: "error",
});
const decodeCoverage = Schema.decodeUnknownOption(configuration, {
  onExcessProperty: "error",
});

const ordered = <A>(rows: readonly A[], key: (row: A) => number | string) =>
  rows.every((row, i) => {
    const prior = rows[i - 1];
    return i === 0 || (prior !== undefined && key(prior) < key(row));
  });

const valid = (data: Telemetry, now: number) =>
  data.counts.attempts + data.counts.outbox === data.deliveries.length &&
  data.counts.attempts ===
    data.deliveries.filter((d) => d.state === "recorded").length &&
  data.counts.seals === data.seals.length &&
  data.counts.rates === data.rates.length &&
  ordered(data.deliveries, (d) => d.key) &&
  ordered(data.seals, (s) => s.bucket) &&
  ordered(data.rates, (r) => r.retrieved) &&
  data.deliveries.every((d) => d.bucket <= now) &&
  data.seals.every((s) => s.bucket + quarter <= now) &&
  data.rates.every((r) => r.retrieved <= now);

/** Generate the protected message from the complete fenced source read.
 * Keep it and its signature separate from both the restored data and its trust pins. */
export const telemetryMessage = (
  cutoff: Cutoff,
  coverage: Coverage,
  telemetry: Telemetry,
  restart?: Restart
): string => {
  try {
    const configured = decodeCoverage(coverage);
    if (
      Option.isNone(configured) ||
      telemetryScope(configured.value.pool) !== cutoff.scope
    ) {
      throw new Error("Invalid telemetry scope");
    }
    const { firstBucket, intervalDays, restartFrom } = configured.value;
    if ((restartFrom === undefined) !== (restart === undefined)) {
      throw new Error("Invalid restart projection");
    }
    const decoded = decodePayload({
      ...(restartFrom === undefined
        ? { version: 1, coverage: { firstBucket, intervalDays } }
        : {
            version: 2,
            coverage: { firstBucket, intervalDays, restartFrom },
            restart,
          }),
      telemetry,
    });
    if (
      Option.isSome(decoded) &&
      (!decoded.value.restart || completeRestart(decoded.value.restart)) &&
      valid(decoded.value.telemetry, cutoff.fencedAtMs) &&
      validWeeks(
        decoded.value.telemetry.toolWeeks,
        configured.value,
        cutoff.fencedAtMs
      )
    ) {
      return cutoffMessage("telemetry", cutoff, decoded.value);
    }
  } catch {
    // Parsed values and diagnostics stay inside the trusted reader.
  }
  throw new Error("Invalid telemetry snapshot");
};

const deliveries = (
  expected: Telemetry,
  actual: Telemetry,
  now: number,
  issues: Set<Reason>
) => {
  const oldest = now - 30 * day;
  const rest = new Map(actual.deliveries.map((row) => [row.key, row]));
  for (const row of expected.deliveries) {
    const found = rest.get(row.key);
    if (!found) {
      issues.add(row.bucket < oldest ? "expired_missing" : "delivery_missing");
    } else if (
      row.bucket !== found.bucket ||
      row.digest !== found.digest ||
      row.state !== found.state
    ) {
      issues.add("delivery_changed");
    }
    rest.delete(row.key);
  }
  if (rest.size > 0) {
    issues.add("delivery_extra");
  }
  for (const data of [expected, actual]) {
    for (const row of data.deliveries) {
      if (row.state !== "recorded") {
        issues.add(
          row.bucket < oldest ? "expired_pending" : "unresolved_delivery"
        );
      }
    }
  }
  if (actual.deliveries.some((row) => row.bucket < oldest)) {
    issues.add("retention_due");
  }
};

const seals = (
  expected: Telemetry,
  actual: Telemetry,
  coverage: typeof policy.Type,
  restart: Restart | undefined,
  fence: number,
  now: number,
  issues: Set<Reason>
) => {
  const oldest = now - coverage.intervalDays * day;
  const rest = new Map(actual.seals.map((s) => [s.bucket, s.digest]));
  const from = Math.max(
    coverage.firstBucket,
    Math.ceil((fence - coverage.intervalDays * day) / quarter) * quarter
  );
  const end = Math.floor(fence / quarter) * quarter;
  const losses = new Set(restart?.losses.map((row) => row.bucket));
  // The reserved opening does not cover a closed quarter until its end.
  let covered = losses.size - Number(losses.has(end));
  for (const row of expected.seals) {
    if (losses.has(row.bucket)) {
      issues.add("coverage_gap");
    }
    if (row.bucket >= from && row.bucket < end) {
      covered += 1;
    }
    if (!rest.has(row.bucket)) {
      issues.add(row.bucket < oldest ? "expired_missing" : "seal_missing");
    } else if (rest.get(row.bucket) !== row.digest) {
      issues.add("seal_changed");
    }
    rest.delete(row.bucket);
  }
  if (
    covered !== (end - from) / quarter ||
    from >= end ||
    expected.deliveries.some((d) => d.bucket < coverage.firstBucket) ||
    expected.seals.some((s) => s.bucket < coverage.firstBucket)
  ) {
    issues.add("coverage_gap");
  }
  if (rest.size > 0) {
    issues.add("seal_extra");
  }
  if (actual.seals.some((row) => row.bucket < oldest)) {
    issues.add("retention_due");
  }
};

// Keep the most recent rate preceding the retention window to price late arrivals.
const rates = (
  expected: Telemetry,
  actual: Telemetry,
  oldest: number,
  issues: Set<Reason>
) => {
  const latest = expected.rates.findLast((r) => r.retrieved < oldest);
  const rest = new Map(actual.rates.map((r) => [r.retrieved, r.digest]));
  for (const row of expected.rates) {
    const expired = latest !== undefined && row.retrieved < latest.retrieved;
    if (!rest.has(row.retrieved)) {
      issues.add(expired ? "expired_missing" : "rates_changed");
    } else if (row.digest !== rest.get(row.retrieved)) {
      issues.add("rates_changed");
    } else if (expired) {
      issues.add("retention_due");
    }
    rest.delete(row.retrieved);
  }
  if (rest.size > 0) {
    issues.add("rates_changed");
  }
};

const matchesPolicy = (
  payload: typeof cutoffPayload.Type,
  required: Coverage,
  scope: string
) =>
  telemetryScope(required.pool) === scope &&
  payload.version === (required.restartFrom === undefined ? 1 : 2) &&
  payload.coverage.restartFrom === required.restartFrom &&
  payload.coverage.firstBucket === required.firstBucket &&
  payload.coverage.intervalDays === required.intervalDays;

type Mode = "capture" | "managed" | "telemetry";

const comparisonResult = (
  state: "pending" | "closed",
  mode: Mode,
  issues: Set<Reason>
): TelemetryResult => {
  if (state === "pending") {
    return hold(
      mode === "capture" && issues.size === 0
        ? "pending_opening_loss"
        : "invalid_snapshot"
    );
  }
  if (issues.size > 0) {
    return { status: "hold", reasons: [...issues].toSorted() };
  }
  return { status: "evidence_matches" };
};

// A matching snapshot is evidence about the pinned cutoff only. Even a
// retention-eligible difference needs a separate decision outside this library.
const compare = (
  mode: Mode,
  trust: Trust,
  evidence: Evidence,
  coverage: Coverage,
  snapshot: Schema.Json
): TelemetryResult => {
  try {
    const opened = openCutoff("telemetry", trust, evidence);
    if (!opened) {
      return hold("untrusted_cutoff");
    }
    const payload = decodePayload(opened.payload);
    const required = decodeCoverage(coverage);
    if (Option.isNone(payload) || Option.isNone(required)) {
      return hold("invalid_snapshot");
    }
    const { telemetry: expected, coverage: claimed } = payload.value;
    if (!matchesPolicy(payload.value, required.value, opened.cutoff.scope)) {
      return hold("untrusted_cutoff");
    }
    const observed = decodeRestored(snapshot);
    if (Option.isNone(observed)) {
      return hold("invalid_snapshot");
    }
    const managed = mode !== "telemetry";
    if (observed.value.leasePresent !== managed) {
      if (managed) {
        return hold("invalid_snapshot");
      }
      return hold("lease_present");
    }
    const actual = observed.value.telemetry;
    const { fencedAtMs } = opened.cutoff;
    if (
      !valid(expected, fencedAtMs) ||
      !valid(actual, trust.nowMs) ||
      !validWeeks(expected.toolWeeks, required.value, fencedAtMs) ||
      !validWeeks(actual.toolWeeks, required.value, fencedAtMs)
    ) {
      return hold("invalid_snapshot");
    }
    const { restart } = payload.value;
    const state = restartState(
      restart,
      observed.value.restart,
      required.value,
      expected,
      fencedAtMs,
      trust.nowMs
    );
    if (state === "invalid") {
      return hold("invalid_snapshot");
    }
    const issues = new Set<Reason>();
    deliveries(expected, actual, trust.nowMs, issues);
    seals(expected, actual, claimed, restart, fencedAtMs, trust.nowMs, issues);
    rates(expected, actual, trust.nowMs - claimed.intervalDays * day, issues);
    if (expected.toolWeeks && actual.toolWeeks) {
      for (const issue of compareWeeks(
        expected.toolWeeks,
        actual.toolWeeks,
        trust.nowMs
      )) {
        issues.add(issue);
      }
    }
    return comparisonResult(state, mode, issues);
  } catch {
    return hold("invalid_snapshot");
  }
};

export const verifyTelemetry = (
  trust: Trust,
  evidence: Evidence,
  coverage: Coverage,
  snapshot: Schema.Json
) => compare("telemetry", trust, evidence, coverage, snapshot);

// Only for the full managed comparison, which separately verifies the lease
// in the Access snapshot. A telemetry-only copy still forbids that relation.
export const compareManagedUsage = (
  trust: Trust,
  evidence: Evidence,
  coverage: Coverage,
  snapshot: Schema.Json,
  mode: "capture" | "managed" = "managed"
) => compare(mode, trust, evidence, coverage, snapshot);

export type { Restart, Coverage } from "./telemetry-shape.ts";
export { Telemetry } from "./telemetry-shape.ts";
export { resultSchema as TelemetryResult };
