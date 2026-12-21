import { createHash } from "node:crypto";

import { Option, Schema } from "effect";
import { openCutoff } from "pool-restore";
import type { Evidence, Trust } from "pool-restore";
import { Telemetry, telemetryScope } from "pool-restore/telemetry";
import type { Coverage } from "pool-restore/telemetry";

import { quarter } from "./contracts.ts";
import { day } from "./ingest.ts";

const hour = 4 * quarter;

/** What the trusted host pins independently of this database: the issuer's
 * key, the pool, the recovery point (cutoff id), the maximum age and the
 * coverage policy. Trust assumptions: the issuer read the complete fenced
 * source of that pool; this database is that pool's (digests bind content,
 * and idle quarters look the same in every pool); the host's LEDGER_ZONE is
 * the intended calendar (commitments are UTC quarters, so a zone only groups
 * them); the host's system clock is correct, which the driver reads whatever
 * clock its caller or layer provides. */
export interface Commitments {
  readonly trust: Omit<Trust, "nowMs">;
  readonly evidence: Evidence;
  readonly coverage: Coverage;
}

// pool-restore's signed telemetry payload, with its coverage checks. The
// intake decodes a capture with the same schema before storing it.
export const decodePayload = Schema.decodeUnknownOption(
  Schema.Struct({
    version: Schema.Literal(1),
    coverage: Schema.Struct({
      firstBucket: Schema.Int.check(
        Schema.isGreaterThanOrEqualTo(0),
        Schema.isMultipleOf(quarter)
      ),
      intervalDays: Schema.Int.check(
        Schema.isBetween({ minimum: 30, maximum: 366 })
      ),
    }),
    telemetry: Telemetry,
  }),
  { onExcessProperty: "error" }
);

type Payload = typeof Telemetry.Type;

// Seal digests by bucket, or nothing when the signed list is not one per
// closed quarter before the fence, or reaches before the coverage start.
const sealsOf = (telemetry: Payload, fence: number, firstBucket: number) => {
  const seals = new Map(telemetry.seals.map((s) => [s.bucket, s.digest]));
  const consistent =
    seals.size === telemetry.seals.length &&
    telemetry.counts.seals === seals.size &&
    telemetry.seals.every(
      (s) => s.bucket >= firstBucket && s.bucket + quarter <= fence
    ) &&
    telemetry.deliveries.every((d) => d.bucket >= firstBucket);
  return consistent ? seals : undefined;
};

// Every closed quarter in the retained coverage needs a seal, as pool-restore's
// verifier requires, or the evidence commits to nothing.
const covered = (
  seals: ReadonlyMap<number, string>,
  from: number,
  to: number
) => {
  for (let at = from; at < to; at += quarter) {
    if (!seals.has(at)) {
      return false;
    }
  }
  return from < to;
};

const opened = (trusted: Commitments, now: number) => {
  const cutoff = openCutoff(
    "telemetry",
    { ...trusted.trust, nowMs: now },
    trusted.evidence
  );
  const payload = decodePayload(cutoff?.payload);
  if (!cutoff || Option.isNone(payload)) {
    return;
  }
  const { pool, firstBucket, intervalDays } = trusted.coverage;
  const { coverage, telemetry } = payload.value;
  const fence = cutoff.cutoff.fencedAtMs;
  const seals = sealsOf(telemetry, fence, firstBucket);
  const retained = Math.ceil((fence - intervalDays * day) / quarter) * quarter;
  const start = Math.max(firstBucket, retained);
  const end = Math.floor(fence / quarter) * quarter;
  const scoped =
    telemetryScope(pool) === cutoff.cutoff.scope &&
    coverage.firstBucket === firstBucket &&
    coverage.intervalDays === intervalDays;
  return scoped && seals && covered(seals, start, end)
    ? { seals, start, end }
    : undefined;
};

/** Whole-interval digests the evidence commits to within [from, to). Empty
 * when the evidence is untrusted, stale, out of scope or incomplete. */
export const committed = (
  trusted: Commitments,
  now: number,
  from: number,
  to: number
): ReadonlyMap<number, string> => {
  const result = new Map<number, string>();
  try {
    const scope = opened(trusted, now);
    if (!scope) {
      return result;
    }
    const last = Math.min(to, scope.end);
    for (let at = Math.max(from, scope.start); at < last; at += quarter) {
      const digest = scope.seals.get(at);
      if (digest !== undefined) {
        result.set(at, digest);
      }
    }
    return result;
  } catch {
    return new Map();
  }
};

/** The same commitments, judged again at another time. */
export const unchanged = (
  a: ReadonlyMap<number, string>,
  b: ReadonlyMap<number, string>
) => a.size === b.size && [...a].every(([at, digest]) => b.get(at) === digest);

const parse = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      bucket: Schema.Int,
      certificate: Schema.Unknown,
      cells: Schema.Unknown,
    })
  ),
  { onExcessProperty: "error" }
);

// The same digest as pool-restore's telemetry projection of ledger_intervals.
const digestOf = (body: string) =>
  createHash("sha256").update(body, "utf-8").digest("hex");

/** Decode each row from the exact text it is hashed from. Keep an hour only
 * when its four rows are exactly the committed intervals. A row that cannot be
 * placed in an hour withholds them all. */
export const matchedHours = (
  from: number,
  digests: ReadonlyMap<number, string>,
  rows: readonly { readonly body: string }[]
) => {
  const read = rows.map(({ body }) => ({
    row: parse(body),
    digest: digestOf(body),
  }));
  const placed = read.flatMap(({ row, digest }) =>
    Option.isSome(row) ? [{ row: row.value, digest }] : []
  );
  if (placed.length !== read.length) {
    return [];
  }
  return [
    ...Map.groupBy(placed, ({ row }) => Math.floor((row.bucket - from) / hour)),
  ].flatMap(([index, group]) => {
    const start = from + index * hour;
    const exact =
      group.length === 4 &&
      group.every(
        ({ row, digest }, i) =>
          row.bucket === start + i * quarter &&
          digests.get(row.bucket) === digest
      );
    return exact ? group.map(({ row }) => row) : [];
  });
};
