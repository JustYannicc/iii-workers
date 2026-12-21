import { readFileSync, statSync } from "node:fs";

import { PgClient } from "@effect/sql-pg";
import { Redacted } from "effect";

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
  PgClient.layer({
    url,
    maxConnections: 1,
    connectTimeout: "5 seconds",
    acquireTimeout: "5 seconds",
    connectionTTL: "1 minute",
    idleTimeout: "10 seconds",
    startupParameters: {
      default_transaction_read_only: "on",
      statement_timeout: "15000",
      idle_in_transaction_session_timeout: "20000",
    },
  });
