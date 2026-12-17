// Producers import this module in their private transaction. No function here is served.
import { Cause, Effect, Option, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { call, CurrentInvocation, defineFunction } from "iii-effect";

import { Change, Projection, readAdminKey, signature } from "./admin-record.ts";
import { search } from "./contracts.ts";

export class AdminAuditError extends Schema.TaggedError<AdminAuditError>()(
  "AdminAuditError",
  {
    reason: Schema.Literals(["invalid", "unavailable"]),
  }
) {}

const invalid = () => new AdminAuditError({ reason: "invalid" });
const unavailable = () => new AdminAuditError({ reason: "unavailable" });
const bounded = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.withTracerEnabled(false),
    Effect.catchCause((cause) =>
      Cause.hasInterrupts(cause) ? Effect.interrupt : Effect.fail(unavailable())
    )
  );

export const initializeAdminAudit = Effect.gen(function* prepareOutbox() {
  const sql = yield* SqlClient.SqlClient;
  const [table] = yield* sql<{
    ready: boolean;
  }>`SELECT to_regclass('events_admin_outbox') IS NOT NULL AS ready`;
  if (table?.ready === true) {
    return;
  }
  yield* sql`CREATE TABLE IF NOT EXISTS events_admin_outbox (
    delivery uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    operation text NOT NULL CHECK(operation IN ('key.revoke','model.enable','model.disable','account.enroll','account.sign_in','account.retire')),
    outcome text NOT NULL CHECK(outcome IN ('applied','failed','uncertain')),
    retry_at timestamptz)`;
}).pipe(bounded);

const change = Schema.decodeUnknownOption(Change, {
  onExcessProperty: "error",
});

export const recordAdminAudit = (input: typeof Change.Type) =>
  Effect.gen(function* enqueue() {
    const decoded = change(input);
    if (Option.isNone(decoded)) {
      return yield* invalid();
    }
    const { operation, outcome } = decoded.value;
    const sql = yield* SqlClient.SqlClient;
    yield* bounded(
      sql`INSERT INTO events_admin_outbox(operation,outcome) VALUES(${operation},${outcome})`
    );
  });

const log = defineFunction({
  id: "engine::log::info",
  description: "Record an informational log entry.",
  input: Schema.Struct({
    data: Schema.Struct({
      "evlog.wide_event": Schema.Literal(true),
      "admin.proof": Schema.String,
    }),
    message: Schema.String,
  }),
  output: Schema.Void,
});

type Guard = Effect.Effect<void, unknown, SqlClient.SqlClient>;
interface Pending {
  readonly delivery: string;
  readonly at: number;
  readonly operation: string;
  readonly outcome: string;
  readonly sent: boolean;
}

const transaction = <A, E, R>(guard: Guard, work: Effect.Effect<A, E, R>) =>
  SqlClient.SqlClient.use((sql) =>
    sql.withTransaction(
      guard.pipe(
        Effect.andThen(work),
        Effect.tap(() => guard)
      )
    )
  );

const claim = Effect.gen(function* claimDelivery() {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<Pending>`WITH candidate AS (
    SELECT delivery, retry_at IS NOT NULL AS sent FROM events_admin_outbox
    WHERE retry_at IS NULL OR retry_at <= clock_timestamp()
    ORDER BY occurred_at,delivery LIMIT 1 FOR UPDATE SKIP LOCKED
  )
  UPDATE events_admin_outbox AS item SET retry_at=clock_timestamp()+interval '5 seconds'
    FROM candidate WHERE item.delivery=candidate.delivery
    RETURNING item.delivery::text, floor(extract(epoch FROM item.occurred_at)*1000)::float8 AS at,
      item.operation,item.outcome,candidate.sent`;
  return row;
});

const projection = Schema.decodeUnknownOption(Projection, {
  onExcessProperty: "error",
});

// A log acknowledgement is not a receipt from the index. Check the next time
// the row is due. Unknown outcomes leave the row pending, never replay the change.
export const deliverAdminAudit = (guard: Guard) =>
  Effect.gen(function* deliver() {
    if ((yield* CurrentInvocation) !== undefined) {
      return yield* invalid();
    }
    const pending = yield* transaction(guard, claim);
    if (!pending) {
      return 0;
    }
    const { delivery, at, operation, outcome, sent } = pending;
    const decoded = projection({
      action: "administration",
      operation,
      outcome,
      delivery,
      at,
    });
    if (Option.isNone(decoded)) {
      return yield* invalid();
    }
    const event = decoded.value;
    if (sent) {
      const found = yield* call(
        search,
        { where: [{ field: "delivery", equals: delivery }], limit: 1 },
        { timeout: "2 seconds" }
      );
      const [first] = found.events;
      if (
        first &&
        first.event.action === event.action &&
        first.event.operation === operation &&
        first.event.outcome === outcome &&
        first.event.at === at &&
        first.event.delivery === delivery
      ) {
        const sql = yield* SqlClient.SqlClient;
        yield* transaction(
          guard,
          sql`DELETE FROM events_admin_outbox WHERE delivery=${delivery}`
        );
        return 1;
      }
    }
    const key = yield* Effect.try({
      try: () => readAdminKey(process.env.EVENTS_ADMIN_KEY_FILE),
      catch: unavailable,
    });
    const message = JSON.stringify(event);
    yield* guard;
    yield* call(
      log,
      {
        message,
        data: {
          "evlog.wide_event": true,
          "admin.proof": signature(key, message),
        },
      },
      { timeout: "2 seconds" }
    ).pipe(
      // The engine log primitive returns undefined on the wire on iii 0.28.
      // A void contract expects JSON null. In either case only search can acknowledge it.
      Effect.catchTag("CallFailed", (failure) =>
        failure.code === "invalid_output" ? Effect.void : Effect.fail(failure)
      )
    );
    return 0;
  }).pipe(bounded);
