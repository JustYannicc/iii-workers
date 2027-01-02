import { readFileSync, statSync } from "node:fs";

import { PgClient } from "@effect/sql-pg";
import { Effect, Fiber, Layer, Redacted, Schedule } from "effect";
import type { SqlError } from "effect/sql";
import { managedSession } from "iii-effect-adapters/managed-postgres";

// The database address comes from an owner-only file. Remote hosts need
// verified TLS, and no other URL option is taken.
export const databaseUrl = (database: string | undefined) => {
  if (database === undefined || statSync(database).mode % 64 !== 0) {
    throw new Error("Private database configuration required");
  }
  const address = readFileSync(database, "utf-8").trim();
  const url = new URL(address);
  if (
    !["postgresql:", "postgres:"].includes(url.protocol) ||
    !url.hostname ||
    [...url.searchParams.keys()].some((key) => key !== "sslmode") ||
    url.searchParams.getAll("sslmode").length > 1 ||
    (url.hostname !== "127.0.0.1" &&
      url.searchParams.get("sslmode") !== "verify-full")
  ) {
    throw new Error("Invalid ledger transport");
  }
  return Redacted.make(address);
};

export const transport = () => databaseUrl(process.env.POOL_DATABASE_URL_FILE);

// Reports hold no lease and write nothing: one read-only session, opened for
// the call and closed when it ends, with a statement and connection budget.
export const readDatabase = (url: Redacted.Redacted) =>
  managedSession(PgClient, 30_000, {
    url,
    connectTimeout: "5 seconds",
    startupParameters: {
      default_transaction_read_only: "on",
      statement_timeout: "15000",
      idle_in_transaction_session_timeout: "20000",
    },
  });

/**
 * Work on the database that a stop interrupts without waiting for its end.
 * While a database stands still, the driver holds an interrupted statement for
 * up to five seconds, and the begin or end of a transaction for longer. The
 * process exits meanwhile, which closes the session, and PostgreSQL rolls back
 * what was not committed.
 */
export const leftAtStop = <A, E, R>(work: Effect.Effect<A, E, R>) =>
  Effect.uninterruptibleMask((restore) =>
    Effect.flatMap(Effect.forkDetach(work), (fiber) =>
      restore(Fiber.join(fiber)).pipe(
        Effect.onInterrupt(() =>
          Effect.sync(() => {
            fiber.interruptUnsafe();
          })
        )
      )
    )
  );

// A scheduled sweep opens a new session. Keep the retry around that
// acquisition alone, before the first fence, statement or price request.
export const tickDatabase = <A>(database: Layer.Layer<A, SqlError.SqlError>) =>
  Layer.effectContext(
    Layer.build(Layer.fresh(database)).pipe(
      Effect.retry({
        times: 2,
        schedule: Schedule.spaced("250 millis"),
        while: ({ reason }) =>
          reason._tag === "ConnectionError" && reason.operation === "connect",
      }),
      Effect.timeout("16 seconds")
    )
  );
