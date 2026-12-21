import { PgClient } from "@effect/sql-pg";
import type { Redacted } from "effect";
import { postgresTransport } from "iii-effect-adapters/postgres-transport";

// The same client must serve route hooks and usage maintenance. A transaction
// cap could cut off a late COMMIT. Only renewals have a shorter cancellation
// deadline, enforced by the lease loop on its dedicated connection.
export const writerDatabase = (url: Redacted.Redacted, heartbeat = false) =>
  PgClient.layer({
    ...postgresTransport(url, 16_000),
    connectTimeout: 5000,
    acquireTimeout: 5000,
    idleTimeout: 12_000,
    ...(heartbeat && { maxConnections: 1 }),
    startupParameters: {
      statement_timeout: "15000",
      lock_timeout: "12000",
      idle_in_transaction_session_timeout: "20000",
    },
  });
