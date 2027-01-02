import { createHash, createPublicKey, verify } from "node:crypto";

import { Cause, Clock, Effect, Option, Schema, Semaphore } from "effect";
import type { Layer } from "effect";
import { SqlClient } from "effect/sql";
import { callerIs, EvlogLogger, implement } from "iii-effect";
import { privateSql } from "iii-effect-adapters/private-sql";
import { openCutoff } from "pool-restore";
import { telemetryScope } from "pool-restore/telemetry";

import { evidenceBytes, evidencePut, EvidenceRefused } from "./contracts.ts";
import { leftAtStop } from "./database.ts";
import type { IntakeTrust } from "./evidence-trust.ts";
import { decodePayload } from "./hourly-evidence.ts";

export interface Intake<E = unknown> {
  readonly trust: IntakeTrust;
  readonly database: Layer.Layer<SqlClient.SqlClient, E>;
}

/** The issuer's worker. A caller name is not authenticated by the engine, so
 * this only routes; the signature is what admits a capture. */
export const issuer = "pools";

// Rows older than the maximum age can never be read; keep a short tail for
// clocks that disagree between the issuer and the reader.
const tail = 3_600_000;
const signaturePattern = /^[0-9a-f]{128}$/u;
const idPattern = /^[0-9a-f]{64}$/u;

const refused = (reason: EvidenceRefused["reason"]) =>
  new EvidenceRefused({ reason });

export interface Capture {
  readonly cutoffId: string;
  readonly capturedAtMs: number;
  readonly fencedAtMs: number;
  readonly digest: string;
}

/** Whether a message is within the size bound, in UTF-8 bytes. The length
 * check comes first because it is free: a string has at least as many UTF-8
 * bytes as UTF-16 units. */
export const withinBound = (message: string) =>
  message.length <= evidenceBytes &&
  Buffer.byteLength(message, "utf-8") <= evidenceBytes;

// The cutoff id inside an already authenticated message.
const signedCutoff = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      cutoff: Schema.Struct({
        cutoffId: Schema.String.check(Schema.isPattern(idPattern)),
      }),
    })
  )
);

/** The capture a message and signature carry, when the signature is the
 * pinned issuer's, the domain is telemetry, the scope is the configured
 * pool's, the signed coverage is the configured coverage, it was captured no
 * later than `now` and fenced within the maximum age. Undefined otherwise; it
 * never throws and reads no database. */
export const verifyCapture = (
  trust: IntakeTrust,
  now: number,
  message: string,
  signature: string
): Capture | undefined => {
  try {
    // Cheap bounds first, then the signature, before parsing anything.
    if (
      message.length === 0 ||
      !withinBound(message) ||
      !message.isWellFormed() ||
      !signaturePattern.test(signature)
    ) {
      return;
    }
    const bytes = Buffer.from(message, "utf-8");
    const key = createPublicKey({
      key: Buffer.from(trust.publicKey, "hex"),
      format: "der",
      type: "spki",
    });
    if (
      key.asymmetricKeyType !== "ed25519" ||
      !verify(null, bytes, key, Buffer.from(signature, "hex"))
    ) {
      return;
    }
    // The id comes from the signed bytes; pool-restore then checks the rest
    // exactly as the hourly read will.
    const signed = signedCutoff(message);
    if (Option.isNone(signed)) {
      return;
    }
    const { cutoffId } = signed.value.cutoff;
    const opened = openCutoff(
      "telemetry",
      {
        domain: "telemetry",
        scope: telemetryScope(trust.pool),
        cutoffId,
        publicKey: trust.publicKey,
        nowMs: now,
        maxAgeMs: trust.maxAgeMs,
      },
      { message, signature }
    );
    const payload = decodePayload(opened?.payload);
    if (
      opened === undefined ||
      Option.isNone(payload) ||
      payload.value.coverage.firstBucket !== trust.firstBucket ||
      payload.value.coverage.intervalDays !== trust.intervalDays
    ) {
      return;
    }
    return {
      cutoffId,
      capturedAtMs: opened.cutoff.capturedAtMs,
      fencedAtMs: opened.cutoff.fencedAtMs,
      digest: createHash("sha256").update(bytes).digest("hex"),
    };
  } catch {
    return undefined;
  }
};

/** The intake's table, for a database this worker initializes itself. */
export const evidenceTable = Effect.gen(function* createEvidenceTable() {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS ledger_evidence (
    cutoff_id text PRIMARY KEY CHECK (cutoff_id ~ '^[0-9a-f]{64}$'),
    captured bigint NOT NULL, fenced bigint NOT NULL, digest text NOT NULL,
    message text NOT NULL, signature text NOT NULL)`;
});

// Insert once per cutoff id. Identical bytes again are a duplicate; other
// bytes under the same id are a conflict and never replace the stored row.
const store = (
  capture: Capture,
  message: string,
  signature: string,
  oldest: number
) =>
  Effect.gen(function* storeCapture() {
    const sql = yield* SqlClient.SqlClient;
    const inserted =
      yield* sql`INSERT INTO ledger_evidence(cutoff_id,captured,fenced,digest,message,signature)
      VALUES (${capture.cutoffId},${capture.capturedAtMs},${capture.fencedAtMs},${capture.digest},${message},${signature})
      ON CONFLICT (cutoff_id) DO NOTHING RETURNING 1`;
    if (inserted.length === 1) {
      yield* sql`DELETE FROM ledger_evidence WHERE fenced < ${oldest}`;
      return { duplicate: false };
    }
    const [prior] = yield* sql<{ readonly same: boolean }>`SELECT
      digest = ${capture.digest} AS same FROM ledger_evidence
      WHERE cutoff_id = ${capture.cutoffId}`;
    if (prior === undefined) {
      return yield* refused("unavailable");
    }
    if (!prior.same) {
      return yield* refused("conflict");
    }
    return { duplicate: true };
  });

// Only the intake's own fixed refusals leave; everything else, a driver's
// message or a defect included, becomes `unavailable`.
const bounded = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.catchCause((cause) => {
      if (Cause.hasInterruptsOnly(cause)) {
        return Effect.interrupt;
      }
      const [only] = cause.reasons;
      return Effect.fail(
        cause.reasons.length === 1 &&
          only !== undefined &&
          Cause.isFailReason(only) &&
          only.error instanceof EvidenceRefused
          ? only.error
          : refused("unavailable")
      );
    })
  );

/** `ledger::evidence::put`. Every refusal before storing is the same
 * `invalid`, and nothing before a valid signature reads the database, so a
 * caller without one learns nothing about what is stored. */
export const putEvidence = <E>(
  intake: Intake<E> | null,
  input: { readonly message: string; readonly signature: string },
  storing: Semaphore.Semaphore
) =>
  bounded(
    Effect.gen(function* acceptCapture() {
      if (intake === null) {
        return yield* refused("unavailable");
      }
      if (!(yield* callerIs((worker) => worker === issuer))) {
        return yield* refused("invalid");
      }
      const now = yield* Clock.currentTimeMillis;
      const capture = verifyCapture(
        intake.trust,
        now,
        input.message,
        input.signature
      );
      if (capture === undefined) {
        return yield* refused("invalid");
      }
      const oldest = now - intake.trust.maxAgeMs - tail;
      // One store at a time, so replays of a genuine capture cannot open a
      // connection each; a call that finds one running is refused, retryable.
      const result = yield* store(
        capture,
        input.message,
        input.signature,
        oldest
      ).pipe(
        Effect.provide(intake.database, { local: true }),
        Effect.timeout("20 seconds"),
        privateSql,
        leftAtStop,
        storing.withPermitsIfAvailable(1)
      );
      return Option.isSome(result)
        ? result.value
        : yield* refused("unavailable");
    })
  );

/** The served function, logging only its outcome: never an id or the bytes. */
export const evidencePutLive = <E>(intake: Intake<E> | null) => {
  const storing = Semaphore.makeUnsafe(1);
  return implement(evidencePut, (input) =>
    Effect.gen(function* storeEvidence() {
      const log = yield* EvlogLogger;
      return yield* putEvidence(intake, input, storing).pipe(
        Effect.tap(({ duplicate }) =>
          Effect.sync(() => {
            log.set({ evidence: { duplicate } });
          })
        ),
        Effect.tapError(({ reason }) =>
          Effect.sync(() => {
            log.set({ evidence: { refused: reason } });
          })
        )
      );
    })
  );
};
