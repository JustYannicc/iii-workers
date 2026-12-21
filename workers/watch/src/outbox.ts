import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import type { SqlError } from "effect/sql";

import { delayFor, initializeGate, lockDestination } from "./delivery-gate.ts";
import type { Publication } from "./notice.ts";

const MAX_ATTEMPTS = 12;
const BASE_BACKOFF_MS = 30_000;
const MAX_BACKOFF_MS = 6 * 60 * 60 * 1000;

export type DeliveryKind = "incident" | "recovery" | "digest";

export interface Delivery {
  readonly eventId: string;
  readonly kind: DeliveryKind;
  /** JSON produced by the producer. The consumer validates it before formatting a message. */
  readonly payload: string;
  readonly incidentId: string | null;
  readonly threadTs: string | null;
  readonly attempt: number;
  readonly owner: string;
  readonly leaseUntil: number;
}

export type ClaimedDelivery = Delivery | undefined;

export type DeliveryResult =
  | { readonly kind: "sent"; readonly threadTs?: string }
  | {
      readonly kind: "failed";
      readonly failure: "transient" | "permanent";
      readonly retryAfterMs?: number;
    };

export interface FailedDelivery {
  readonly eventId: string;
  readonly kind: DeliveryKind;
  readonly attempts: number;
  readonly failedAt: number;
  readonly failure: "transient" | "permanent";
}

export interface IncidentPayload {
  readonly action: "opened" | "updated" | "recovered";
  readonly details: string;
  readonly eventId: string;
  readonly incidentId: string;
  readonly key: string;
  readonly kind: string;
  readonly openedAt: number | null;
  readonly provider: string;
  readonly severity: "warning" | "critical";
  readonly updatedAt: number;
}

export interface DigestPayload {
  readonly at: number;
  readonly kind: "digest";
  readonly text: string;
}

export type OutboxPayload = IncidentPayload | DigestPayload | Publication;

const OutboxRow = Schema.Struct({
  attempts: Schema.Int,
  available_at: Schema.Int,
  delivery_id: Schema.String,
  incident_id: Schema.NullOr(Schema.String),
  kind: Schema.Literals(["incident", "recovery", "digest"]),
  lease_owner: Schema.NullOr(Schema.String),
  lease_until: Schema.NullOr(Schema.Int),
  payload: Schema.String,
  status: Schema.Literals(["pending", "claimed", "sent", "dead"]),
  thread_ts: Schema.NullOr(Schema.String),
});
type OutboxRecord = typeof OutboxRow.Type;

const FailedRow = Schema.Struct({
  attempts: Schema.Int,
  delivery_id: Schema.String,
  failed_at: Schema.Int,
  failure: Schema.Literals(["transient", "permanent"]),
  kind: Schema.Literals(["incident", "recovery", "digest"]),
});

const decodeRows = <A, I>(schema: Schema.Codec<A, I>) =>
  Schema.decodeUnknownEffect(Schema.Array(schema));

const rows = <A, I>(
  statement: Effect.Effect<readonly unknown[], SqlError.SqlError>,
  schema: Schema.Codec<A, I>
) => statement.pipe(Effect.flatMap(decodeRows(schema)));

/** Durable notification records. Callers place mutations in their fenced transaction. */
export const initialize = Effect.gen(function* initializeOutbox() {
  const sql = yield* SqlClient.SqlClient;
  yield* initializeGate;
  yield* sql`CREATE TABLE IF NOT EXISTS watch_outbox (
    delivery_id TEXT PRIMARY KEY,
    dedupe_key TEXT NOT NULL UNIQUE,
    incident_id TEXT,
    kind TEXT NOT NULL,
    payload TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    available_at DOUBLE PRECISION NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    lease_owner TEXT,
    lease_until DOUBLE PRECISION,
    sent_at DOUBLE PRECISION,
    failed_at DOUBLE PRECISION,
    failure TEXT,
    thread_ts TEXT,
    created_at DOUBLE PRECISION NOT NULL
  )`;
  yield* sql`CREATE INDEX IF NOT EXISTS watch_outbox_due
    ON watch_outbox (status, available_at, lease_until)`;
  yield* sql`CREATE TABLE IF NOT EXISTS watch_incidents (
    incident_id TEXT PRIMARY KEY,
    provider TEXT NOT NULL,
    kind TEXT NOT NULL,
    signal_key TEXT NOT NULL,
    state TEXT NOT NULL,
    severity TEXT NOT NULL,
    details TEXT NOT NULL,
    opened_at DOUBLE PRECISION NOT NULL,
    updated_at DOUBLE PRECISION NOT NULL,
    last_notified_at DOUBLE PRECISION NOT NULL,
    healthy_samples INTEGER NOT NULL DEFAULT 0,
    revision INTEGER NOT NULL DEFAULT 1,
    thread_ts TEXT
  )`;
  yield* sql`CREATE UNIQUE INDEX IF NOT EXISTS watch_incidents_open_key
    ON watch_incidents (provider, kind, signal_key) WHERE state = 'open'`;
  yield* sql`CREATE INDEX IF NOT EXISTS watch_incidents_state
    ON watch_incidents (state, provider, opened_at)`;
});

const asDelivery = (row: OutboxRecord): Delivery | undefined => {
  if (
    row.status !== "claimed" ||
    row.lease_owner === null ||
    row.lease_until === null
  ) {
    return undefined;
  }
  return {
    attempt: row.attempts,
    eventId: row.delivery_id,
    incidentId: row.incident_id,
    kind: row.kind,
    leaseUntil: row.lease_until,
    owner: row.lease_owner,
    payload: row.payload,
    threadTs: row.thread_ts,
  };
};

const backoff = (attempt: number) =>
  Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** Math.min(attempt - 1, 10));

/** Inserts one idempotent delivery. A key may represent an incident revision or a digest window. */
export const enqueue = (input: {
  readonly dedupeKey: string;
  readonly deliveryId?: string;
  readonly kind: DeliveryKind;
  readonly payload: OutboxPayload;
  readonly incidentId?: string;
  readonly at: number;
}) =>
  Effect.gen(function* enqueueDelivery() {
    const sql = yield* SqlClient.SqlClient;
    const encoded = JSON.stringify(input.payload);
    const eventId = input.deliveryId ?? crypto.randomUUID();
    // Keep the incident minute for revision ordering. A new notice becomes
    // due at insertion, on the same database clock used by delivery health.
    const availableAt = input.dedupeKey.startsWith("notice:")
      ? sql`floor(extract(epoch FROM clock_timestamp())*1000)`
      : input.at;
    const inserted = yield* sql`INSERT INTO watch_outbox
      (delivery_id, dedupe_key, incident_id, kind, payload, status, available_at, created_at)
      VALUES (${eventId}, ${input.dedupeKey}, ${input.incidentId ?? null}, ${input.kind}, ${encoded}, 'pending', ${availableAt}, ${input.at})
      ON CONFLICT (dedupe_key) DO NOTHING RETURNING delivery_id`;
    if (inserted.length > 0) {
      return { duplicate: false, eventId };
    }
    const existing = yield* rows(
      sql`SELECT delivery_id FROM watch_outbox WHERE dedupe_key = ${input.dedupeKey}`,
      Schema.Struct({ delivery_id: Schema.String })
    );
    const [row] = existing;
    if (row === undefined) {
      return yield* Effect.die(new Error("outbox insert was not readable"));
    }
    return { duplicate: true, eventId: row.delivery_id };
  });

/** Enqueue a weekly digest. Replaying a scheduled interval keeps the original delivery id. */
export const enqueueDigest = (input: {
  readonly key: string;
  readonly at: number;
  readonly text: string;
}) =>
  enqueue({
    at: input.at,
    dedupeKey: `digest:${input.key}`,
    kind: "digest",
    payload: { at: input.at, kind: "digest", text: input.text },
  });

/** Atomically leases the oldest due record. Expired leases are reclaimed after a worker restart. */
export const claim = (input: {
  readonly owner: string;
  readonly now: number;
  readonly leaseMs: number;
  readonly notices?: boolean;
}) =>
  Effect.gen(function* claimDelivery() {
    const sql = yield* SqlClient.SqlClient;
    if (
      !Number.isSafeInteger(input.now) ||
      input.now < 0 ||
      !Number.isSafeInteger(input.leaseMs) ||
      input.leaseMs <= 0 ||
      !Number.isSafeInteger(input.now + input.leaseMs)
    ) {
      return yield* Effect.die(new Error("Invalid delivery lease"));
    }
    if ((yield* lockDestination) > input.now) {
      return;
    }
    const scope =
      input.notices === true
        ? sql`dedupe_key LIKE 'notice:%'`
        : sql`dedupe_key NOT LIKE 'notice:%'`;
    // A missing acknowledgment leaves the outcome unknown. Exhaustion
    // still applies when every attempt ended in a lost reply.
    yield* sql`UPDATE watch_outbox SET status = 'dead', failure = 'transient',
      failed_at = ${input.now}, lease_owner = NULL, lease_until = NULL
      WHERE ${scope} AND status = 'claimed' AND lease_until <= ${input.now} AND attempts >= ${MAX_ATTEMPTS}`;
    const due = yield* rows(
      sql`SELECT delivery_id FROM watch_outbox
        WHERE ${scope} AND ((status = 'pending' AND available_at <= ${input.now})
           OR (status = 'claimed' AND lease_until <= ${input.now}))
          AND NOT EXISTS (SELECT 1 FROM watch_outbox active
            WHERE ${scope} AND active.status = 'claimed' AND active.lease_until > ${input.now})
          AND (incident_id IS NULL OR NOT EXISTS (
            SELECT 1 FROM watch_outbox prior
            WHERE ${scope} AND prior.incident_id = watch_outbox.incident_id
              AND prior.delivery_id <> watch_outbox.delivery_id
              AND prior.status IN ('pending','claimed','dead')
              AND (prior.created_at < watch_outbox.created_at OR
                (prior.created_at = watch_outbox.created_at AND prior.delivery_id < watch_outbox.delivery_id))
          ))
        ORDER BY available_at, created_at, delivery_id LIMIT 1`,
      Schema.Struct({ delivery_id: Schema.String })
    );
    const [candidate] = due;
    if (candidate === undefined) {
      return;
    }
    const changed = yield* rows(
      sql`UPDATE watch_outbox SET status = 'claimed', lease_owner = ${input.owner},
        lease_until = ${input.now + input.leaseMs}, attempts = attempts + 1
        WHERE delivery_id = ${candidate.delivery_id}
          AND ((status = 'pending' AND available_at <= ${input.now})
            OR (status = 'claimed' AND lease_until <= ${input.now}))
        RETURNING *`,
      OutboxRow
    );
    const [row] = changed;
    if (row === undefined) {
      return;
    }
    const delivery = asDelivery(row);
    if (delivery === undefined) {
      return yield* Effect.die(new Error("claimed outbox row has no lease"));
    }
    if (row.incident_id !== null) {
      const threads = yield* rows(
        sql`SELECT thread_ts FROM watch_incidents WHERE incident_id = ${row.incident_id}`,
        Schema.Struct({ thread_ts: Schema.NullOr(Schema.String) })
      );
      const [thread] = threads;
      return { ...delivery, threadTs: thread?.thread_ts ?? delivery.threadTs };
    }
    return delivery;
  });

/** Records success or schedules bounded retry. Returns false for an expired or superseded claim. */
export const acknowledge = (input: {
  readonly attempt: number;
  readonly eventId: string;
  readonly owner: string;
  readonly now: number;
  readonly result: DeliveryResult;
}) =>
  Effect.gen(function* acknowledgeDelivery() {
    if (
      !Number.isSafeInteger(input.now) ||
      input.now < 0 ||
      !Number.isSafeInteger(input.now + 86_400_000)
    ) {
      return yield* Effect.die(new Error("Invalid acknowledgment time"));
    }
    const blockedUntil = yield* lockDestination;
    const sql = yield* SqlClient.SqlClient;
    if (input.result.kind === "sent") {
      const changed =
        yield* sql`UPDATE watch_outbox SET status = 'sent', sent_at = ${input.now},
        lease_owner = NULL, lease_until = NULL, failure = NULL
        WHERE delivery_id = ${input.eventId} AND status = 'claimed'
          AND attempts = ${input.attempt} AND lease_owner = ${input.owner}
          AND lease_until > ${input.now} RETURNING delivery_id`;
      if (changed.length > 0 && input.result.threadTs !== undefined) {
        yield* sql`UPDATE watch_incidents SET thread_ts = COALESCE(thread_ts, ${input.result.threadTs})
          WHERE incident_id = (SELECT incident_id FROM watch_outbox WHERE delivery_id = ${input.eventId})`;
      }
      return changed.length > 0;
    }

    // The attempt also fences delayed replies when an owner name is reused.
    const { attempt } = input;
    const exhausted =
      input.result.failure === "permanent" || attempt >= MAX_ATTEMPTS;
    const cooldown = delayFor(input.result.retryAfterMs);
    const retryAt = input.now + Math.max(backoff(attempt), cooldown);
    const changed = yield* sql`UPDATE watch_outbox SET
      status = ${exhausted ? "dead" : "pending"},
      available_at = ${retryAt}, lease_owner = NULL, lease_until = NULL,
      failed_at = ${input.now}, failure = ${input.result.failure}
      WHERE delivery_id = ${input.eventId} AND status = 'claimed'
        AND attempts = ${input.attempt} AND lease_owner = ${input.owner}
        AND lease_until > ${input.now} RETURNING delivery_id`;
    if (changed.length > 0 && cooldown > 0) {
      const deadline = Math.max(blockedUntil, input.now + cooldown);
      const written = yield* sql<{
        blocked_until: number;
      }>`UPDATE watch_delivery_gate SET blocked_until = ${deadline}
        WHERE singleton = 1 RETURNING blocked_until`;
      if (written.length !== 1 || written[0]?.blocked_until !== deadline) {
        return yield* Effect.die(
          new Error("Delivery deadline was not recorded")
        );
      }
    }
    return changed.length > 0;
  });

/** The terminal queue entries that need an operator alarm or manual repair. */
export const inspectFailed = (limit = 100) =>
  Effect.gen(function* listFailed() {
    const sql = yield* SqlClient.SqlClient;
    const found = yield* rows(
      sql`SELECT delivery_id, kind, attempts, failed_at, failure FROM watch_outbox
        WHERE status = 'dead' ORDER BY failed_at LIMIT ${limit}`,
      FailedRow
    );
    return found.map((row) => ({
      attempts: row.attempts,
      eventId: row.delivery_id,
      failedAt: row.failed_at,
      failure: row.failure,
      kind: row.kind,
    }));
  });
