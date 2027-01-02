import { ToolReport } from "@iii-workers/pools-tools/report";
import * as Schema from "effect/Schema";
import { defineFunction } from "iii-effect/contract";

import { ToolsUnavailable } from "./tools-error.ts";
import { UsageUnavailable } from "./usage-error.ts";

export { ToolsUnavailable } from "./tools-error.ts";
export { UsageUnavailable } from "./usage-error.ts";

export const quarter = 900_000;
export const bucketTime = (ms: number) => Math.floor(ms / quarter) * quarter;

export const bounds = [
  0, 10, 25, 50, 100, 200, 350, 500, 750, 1000, 1500, 2000, 3000, 5000, 10_000,
  15_000, 30_000, 60_000, 120_000, 300_000, 600_000, 900_000, 1_800_000,
  3_600_000,
] as const;
export const latencyBucket = (ms: number) =>
  Number.isFinite(ms) && ms >= 0
    ? (bounds.find((limit) => ms <= limit) ?? null)
    : null;

const Time = Schema.NullOr(Schema.Literals(bounds));
const Count = Schema.NullOr(
  Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 2_147_483_647 }))
);
const Bucket = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isMultipleOf(quarter)
);
const Label = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/u)
);

const Model = Schema.String.check(
  Schema.isMaxLength(192),
  Schema.isPattern(
    /^(?:@[A-Za-z0-9_-]+\/|~)?[A-Za-z0-9][A-Za-z0-9_.:/-]*(?:@[A-Za-z0-9_-]+)?$/u
  )
);

// Only resolved catalog names and verified team labels may enter the outbox.
const TurnSchema = Schema.Struct({
  team: Label,
  provider: Label,
  model: Model,
  bucket: Bucket,
  status: Schema.Literals([
    "ok",
    "throttled",
    "denied",
    "failed",
    "interrupted",
  ]),
  input: Count,
  output: Count,
  cacheRead: Count,
  cacheWrite: Count,
  latencyMs: Time,
  waitMs: Time,
  generationMs: Time,
  peakStreams: Count,
  final: Schema.Boolean,
  actualUsd: Schema.NullOr(
    Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1_000_000 }))
  ),
});
export { TurnSchema as Turn };
export type Turn = typeof TurnSchema.Type;

const DeliverySchema = Schema.Struct({
  deliveryId: Schema.String.check(Schema.isUUID(4)),
  turn: TurnSchema,
});
export { DeliverySchema as Delivery };
export type Delivery = typeof DeliverySchema.Type;

const SealSchema = Schema.Struct({
  bucket: Bucket,
  // Version 1 requires final, non-denied attempts with known positive token
  // totals for every witness. Unmarked seals counted admissions alone.
  witnessVersion: Schema.optionalKey(Schema.Literal(1)),
  poolSafe: Schema.Boolean,
  // Only the last quarter of a local day can certify the pool for that day.
  // Older seals omit this field and cannot certify a day.
  poolDaySafe: Schema.optionalKey(Schema.Boolean),
  teams: Schema.Array(Label),
  segments: Schema.optionalKey(Schema.Boolean),
  cells: Schema.optionalKey(
    Schema.Array(Schema.Struct({ team: Label, provider: Label, model: Model }))
  ),
});
export { SealSchema as Seal };
export type Seal = typeof SealSchema.Type;

export const status = defineFunction({
  title: "Check whether ledger upkeep runs",
  id: "ledger::status",
  description:
    "Check whether ledger maintenance is running without returning usage or enrollment.",
  input: Schema.Struct({}),
  output: Schema.Struct({
    state: Schema.Literals(["disabled", "waiting", "ready", "unavailable"]),
  }),
  readOnly: true,
});

export const toolsReport = defineFunction({
  callerBound: true,
  id: "ledger::tools::report",
  description:
    "Read four closed UTC weeks of released pool tool counts for the gateway.",
  input: Schema.Struct({}),
  output: ToolReport,
  error: ToolsUnavailable,
  internal: true,
  readOnly: true,
});

/** The largest signed capture the intake reads, in UTF-8 bytes. */
export const evidenceBytes = 32 * 1024 * 1024;

// Fixed text only: a refusal never carries anything from the input.
export class EvidenceRefused extends Schema.TaggedError<EvidenceRefused>()(
  "EvidenceRefused",
  { reason: Schema.Literals(["invalid", "conflict", "unavailable"]) }
) {
  override get message() {
    return `Evidence refused: ${this.reason}`;
  }
}

export const evidencePut = defineFunction({
  callerBound: true,
  id: "ledger::evidence::put",
  description:
    "Store one signed hourly capture of this pool once, after checking it against Ledger's own issuer key, pool and coverage. Only the pools worker's issuer calls it.",
  internal: true,
  onBehalf: "nobody_else",
  input: Schema.Struct({
    message: Schema.String.annotate({
      title: "Signed message",
      description: `The exact signed telemetry message, at most ${evidenceBytes} UTF-8 bytes.`,
    }),
    signature: Schema.String.annotate({
      title: "Signature",
      description:
        "The issuer's Ed25519 signature of the message, 128 lowercase hex digits.",
    }),
  }),
  output: Schema.Struct({
    duplicate: Schema.Boolean.annotate({
      description: "True when this exact capture was already stored.",
    }),
  }),
  error: EvidenceRefused,
});

// The private Report contains measures the dashboard must never release.
const UsageTotals = Schema.Struct({
  // Sum input + output only when both are known. Cache tokens are already in input.
  tokens: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});
const UsagePeriodSchema = Schema.Struct({
  from: Schema.Int,
  to: Schema.Int,
  state: Schema.Literals(["complete", "missing"]),
  enrollment: Schema.optionalKey(Schema.Literals(["unobserved", "partial"])),
  pool: Schema.NullOr(UsageTotals),
  tokensPerPersonPerDay: Schema.NullOr(Schema.Finite),
  teams: Schema.Array(
    Schema.Struct({
      team: Label,
      totals: UsageTotals,
    })
  ),
});
export type UsagePeriod = typeof UsagePeriodSchema.Type;
const UsageReportSchema = Schema.Struct({
  zone: Schema.String,
  previous: UsagePeriodSchema,
  current: UsagePeriodSchema,
  unequalExposure: Schema.Boolean,
});
export { UsageReportSchema as UsageReport };
export type UsageReport = typeof UsageReportSchema.Type;

export const usageReport = defineFunction({
  callerBound: true,
  id: "ledger::usage::report",
  description:
    "Read pooled token usage for the last full local day or the last 7, 30 or 90 days, beside the period before, counting only groups of at least three people.",
  input: Schema.Struct({
    days: Schema.Literals([1, 7, 30, 90]).annotate({
      description:
        "1 for the last full local day, or 7, 30 or 90 for that many full local days",
    }),
  }),
  internal: true,
  output: UsageReportSchema,
  error: UsageUnavailable,
  readOnly: true,
});
