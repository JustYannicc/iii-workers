import { Clock, Effect, Logger, Option, References, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { AdminAuditError, adminAuditStatus } from "events/admin";
import { CurrentInvocation } from "iii-effect";
import { check, current } from "iii-effect-adapters/generation";
import type { Generation } from "iii-effect-adapters/generation";
import { privateSql } from "iii-effect-adapters/private-sql";

import { publish } from "./health-file.ts";

// The SQL row type alone cannot establish that the driver returned both
// flags. Pending work may still be on time, but missing flags prove nothing.
const healthyProjection = Schema.is(
  Schema.Struct({ pending: Schema.Boolean, degraded: Schema.Literal(false) })
);

// An empty queue says nothing about whether this role can claim a row
// or remove it after confirmation. Check even before the first delivery.
const deliveryStatus = Effect.gen(function* readDeliveryStatus() {
  const sql = yield* SqlClient.SqlClient;
  const [access] = yield* sql<{ ready: boolean }>`SELECT
    pg_catalog.has_table_privilege('events_admin_outbox', 'SELECT')
    AND pg_catalog.has_table_privilege('events_admin_outbox', 'DELETE')
    AND pg_catalog.has_column_privilege('events_admin_outbox', 'attempts', 'UPDATE')
    AND pg_catalog.has_column_privilege('events_admin_outbox', 'retry_at', 'UPDATE')
    AND NOT pg_catalog.row_security_active('events_admin_outbox') AS ready`;
  if (access?.ready !== true) {
    return yield* Effect.fail(new AdminAuditError({ reason: "unavailable" }));
  }
  return yield* adminAuditStatus;
});

// Read-only checks must not pin the generation row while waiting on the
// projection table. Verify ownership before and after the independent read.
export const auditReading = (token: Generation) =>
  Effect.gen(function* sample() {
    const sql = yield* SqlClient.SqlClient;
    // A PostgreSQL dialect alone could forward lease values to the engine.
    // A savepoint would keep the lease lock and timeout in its parent.
    if (
      sql.driver !== "pg" ||
      (yield* CurrentInvocation) !== undefined ||
      Option.isSome(yield* Effect.serviceOption(sql.transactionService))
    ) {
      return yield* Effect.fail(new AdminAuditError({ reason: "unavailable" }));
    }
    yield* check(token);
    const status = yield* sql.withTransaction(
      Effect.andThen(sql`SET LOCAL statement_timeout = '750ms'`, deliveryStatus)
    );
    yield* check(token);
    return !healthyProjection(status);
  }).pipe(privateSql);

// One writer per private task directory. An unavailable reading is never
// evidence of recovery. A failed write leaves the previous reading to expire.
export const auditTransitions = <E, R>(
  sample: Effect.Effect<boolean, E, R>,
  file?: string,
  fresh?: () => boolean
) => {
  let degraded = false;
  return Effect.gen(function* update() {
    const next = yield* sample.pipe(
      Effect.timeout(1000),
      Effect.orElseSucceed(() => true)
    );
    yield* publish(
      file,
      {
        checkedAt: yield* Clock.currentTimeMillis,
        healthy: !next,
      },
      fresh
    );
    if (degraded === next) {
      return null;
    }
    degraded = next;
    return degraded ? "degraded" : "recovered";
  });
};
export const monitorAudit = (token: Generation, file?: string) =>
  auditTransitions(auditReading(token), file, () => current(token)).pipe(
    Effect.flatMap((change) => {
      if (!change) {
        return Effect.void;
      }
      // Only these static messages leave the private SQL boundary.
      return Effect.logWarning(
        change === "degraded"
          ? "Administrative event delivery is delayed or unavailable"
          : "Administrative event delivery recovered"
      ).pipe(
        Effect.provideService(References.CurrentLogAnnotations, {}),
        Effect.provideService(References.CurrentLogSpans, []),
        Effect.provideService(
          References.CurrentLoggers,
          new Set([Logger.defaultLogger])
        )
      );
    }),
    Effect.andThen(Effect.sleep(30_000)),
    Effect.forever
  );
