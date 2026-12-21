import { Schema } from "effect";

import { toolWeeks } from "./tool-weeks.ts";

const quarter = 900_000;
const epoch = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const bucket = epoch.check(Schema.isMultipleOf(quarter));
const digest = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u));
const generation = Schema.Int.check(Schema.isGreaterThan(0));
const writer = Schema.Struct({ generation, poolHash: digest, digest });
const progress = Schema.Struct({
  generation,
  first: bucket,
  next: bucket,
  digest,
});
const boundary = Schema.Struct({
  opening: Schema.optionalKey(Schema.Boolean),
  generation,
  first: bucket,
  through: bucket,
  finalizedAt: Schema.NullOr(epoch),
  digest,
});
const loss = Schema.Struct({
  opening: Schema.optionalKey(Schema.Boolean),
  bucket,
  generation,
  digest,
});
const admission = Schema.Struct({ key: digest, bucket, digest });

export const restartSchema = Schema.Struct({
  counts: Schema.Struct({
    writers: Schema.Literal(1),
    cursors: Schema.Literal(1),
    ranges: epoch,
    losses: epoch,
    admissions: epoch,
  }),
  writer,
  cursor: progress,
  ranges: Schema.Array(boundary),
  losses: Schema.Array(loss),
  admissions: Schema.Array(admission),
});
export type Restart = typeof restartSchema.Type;

const delivery = Schema.Struct({
  key: digest,
  bucket,
  state: Schema.Literals(["pending", "ready", "recorded"]),
  digest,
});
const seal = Schema.Struct({ bucket, digest });
const rate = Schema.Struct({ retrieved: epoch, digest });

// Commit to every delivery in both tables, each whole interval (certificate
// and cells) and each pricing snapshot. Only the protected evidence holds hashes.
const TelemetrySchema = Schema.Struct({
  counts: Schema.Struct({
    attempts: epoch,
    outbox: epoch,
    seals: epoch,
    rates: epoch,
  }),
  deliveries: Schema.Array(delivery),
  seals: Schema.Array(seal),
  rates: Schema.Array(rate),
  toolWeeks: Schema.optionalKey(toolWeeks),
});
export { TelemetrySchema as Telemetry };
export type Telemetry = typeof TelemetrySchema.Type;

export const policy = Schema.Struct({
  firstBucket: bucket,
  restartFrom: Schema.optionalKey(bucket),
  intervalDays: Schema.Int.check(
    Schema.isBetween({ minimum: 30, maximum: 366 })
  ),
});
export const poolName = Schema.String.check(
  Schema.isNonEmpty(),
  Schema.isTrimmed()
);
export const configuration = Schema.Struct({
  pool: poolName,
  ...policy.fields,
  toolWeeks: Schema.optionalKey(Schema.Literal(true)),
});
export type Coverage = typeof configuration.Type;

export const cutoffPayload = Schema.Struct({
  version: Schema.Literals([1, 2]),
  coverage: policy,
  telemetry: TelemetrySchema,
  restart: Schema.optionalKey(restartSchema),
});
export const restored = Schema.Struct({
  leasePresent: Schema.Boolean,
  telemetry: TelemetrySchema,
  restart: Schema.optionalKey(restartSchema),
});
