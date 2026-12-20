// Run with PROXY_TEST_PORT and PROXY_TEST_PASSWORD on a fresh loopback database.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { PgClient } from "@effect/sql-pg";
import { Effect, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { initializeAdminAuditInTransaction } from "events/admin";
import {
  acquire,
  createLeaseTable,
  fenced,
  lookup,
  release,
} from "iii-effect-adapters/generation";
import { privateSql } from "iii-effect-adapters/private-sql";

import { accountAudit } from "../src/proxy/account-audit.ts";

const port = Number(process.env.PROXY_TEST_PORT);
const password = process.env.PROXY_TEST_PASSWORD;
assert.ok(
  Number.isInteger(port) && port > 1024 && port <= 65_535 && port !== 5432
);
assert.ok(password !== undefined && password.length > 0);
export const proxyDatabase = PgClient.layer({
  database: "postgres",
  username: "postgres",
  host: "127.0.0.1",
  port,
  password: Redacted.make(password),
});

export const proveAccountAudit = Effect.gen(function* proveAccountAudit() {
  const sql = yield* SqlClient.SqlClient;
  assert.deepEqual(
    yield* sql`SELECT tablename FROM pg_tables WHERE schemaname = 'public'`,
    []
  );
  yield* createLeaseTable;
  const pool = randomUUID();
  const take = () => acquire(pool, randomUUID(), 60_000);
  const first = yield* take();
  yield* fenced(first, initializeAdminAuditInTransaction);
  const audit = yield* accountAudit(first);
  const signIn = "account.sign_in";
  let calls = 0;
  const applied = Effect.sync(() => {
    calls += 1;
    return "applied" as const;
  });
  const denied = yield* Effect.isFailure(
    sql.withTransaction(audit.perform("nested", signIn, applied))
  );
  assert.ok(denied);
  assert.equal(calls, 0);

  // A lost answer leaves only an uncertain outcome and quarantines this
  // slot. A second writer cannot start or project a second outcome.
  yield* Effect.flip(audit.perform("lost", signIn, Effect.fail("lost")));
  yield* Effect.flip(audit.available("lost"));
  yield* Effect.flip(audit.perform("lost", signIn, applied));
  yield* Effect.flip(
    audit.perform("refused", signIn, Effect.succeed("denied" as const))
  );
  yield* audit.available("refused");
  yield* Effect.flip(
    audit.perform("conflict", signIn, Effect.succeed("failed" as const))
  );
  yield* audit.available("conflict");
  assert.equal(calls, 0);

  // Fail the outbox insert after a successful swap. The resolution must
  // roll back with it, leaving a pending intent for the next generation.
  yield* sql`ALTER TABLE events_admin_outbox ADD CONSTRAINT reject_applied CHECK(outcome <> 'applied')`;
  yield* Effect.flip(audit.perform("rollback", signIn, applied));
  yield* sql`ALTER TABLE events_admin_outbox DROP CONSTRAINT reject_applied`;
  yield* Effect.flip(audit.available("rollback"));
  assert.equal(calls, 1);
  // Loss of the process just after the intent, before dispatch.
  yield* Effect.exit(audit.perform("crash", signIn, Effect.interrupt));
  yield* Effect.flip(audit.available("crash"));
  // Read with a separate transaction while the external call is in flight.
  // A successor takes the lease and recovers before the old reply arrives.
  const successor = randomUUID();
  // A refresh is private. It must still exclude concurrent administrator
  // writes and leave a quarantine record on an interrupted generation.
  const rotate = Effect.gen(function* rotate() {
    yield* Effect.flip(audit.perform("rotation", signIn, applied));
    return "applied" as const;
  });
  yield* audit.perform("rotation", "refresh", rotate, {
    step: "commit",
    digest: "a".repeat(64),
  });
  yield* audit.available("rotation");
  yield* Effect.exit(
    audit.perform("orphan", "refresh", Effect.interrupt, {
      step: "commit",
      digest: "a".repeat(64),
    })
  );
  const afterSwap = Effect.gen(function* loseLease() {
    yield* Effect.flip(audit.available("late"));
    yield* Effect.flip(audit.perform("late", signIn, applied));
    yield* release(first);
    const replacement = yield* acquire(pool, successor, 60_000);
    yield* accountAudit(replacement);
    return "applied" as const;
  });
  yield* Effect.flip(audit.perform("late", signIn, afterSwap));
  yield* Effect.flip(audit.perform("stale", signIn, applied));
  const next = yield* lookup(pool, successor);
  const current = yield* accountAudit(next);
  yield* accountAudit(next);
  for (const account of ["lost", "rollback", "crash", "late", "orphan"]) {
    yield* Effect.flip(current.available(account));
    yield* Effect.flip(current.perform(account, signIn, applied));
    yield* Effect.flip(
      current.perform(account, "refresh", applied, {
        step: "commit",
        digest: "a".repeat(64),
      })
    );
  }
  yield* current.perform("healthy", signIn, applied);
  assert.equal(calls, 2);
  const events = yield* sql<{
    operation: string;
    outcome: string;
  }>`SELECT * FROM events_admin_outbox`;
  assert.equal(events.length, 6);
  assert.equal(
    events.every((row) => row.operation === signIn),
    true
  );
  assert.deepEqual(events.map((row) => row.outcome).toSorted(), [
    "applied",
    "failed",
    "uncertain",
    "uncertain",
    "uncertain",
    "uncertain",
  ]);
  assert.equal(JSON.stringify(events).includes(pool), false);
  assert.deepEqual(
    yield* sql`SELECT id FROM pool_account_audit WHERE outcome IS NULL`,
    []
  );
  return current;
}).pipe(privateSql);
