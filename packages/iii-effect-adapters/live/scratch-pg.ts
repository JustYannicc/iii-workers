// Only a disposable loopback PostgreSQL instance with a random port.
import assert from "node:assert/strict";

import { PgClient } from "@effect/sql-pg";
import { Redacted } from "effect";

const port = Number(process.env.LEASE_TEST_PORT);
assert.ok(
  Number.isInteger(port) && port > 1024 && port <= 65_535 && port !== 5432
);
const password = process.env.LEASE_TEST_PASSWORD;
assert.ok(password !== undefined && password.length > 0);
export const databaseLayer = (database: string) =>
  PgClient.layer({
    database,
    host: "127.0.0.1",
    password: Redacted.make(password),
    port,
    username: "postgres",
  });
export const pg = databaseLayer("postgres");
