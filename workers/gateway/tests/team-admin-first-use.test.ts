import assert from "node:assert/strict";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { acquire, createLeaseTable } from "iii-effect-adapters/generation";
import { test } from "vitest";

import { adminJournal } from "../src/team/managed-admin-audit.ts";
import { postgres } from "./team-postgres.ts";

test("the first journal write is ready only after commit and retries after rollback", async () => {
  await Effect.runPromise(
    Effect.gen(function* journalRollback() {
      const sql = yield* SqlClient.SqlClient;
      yield* createLeaseTable;
      const token = yield* acquire("example", "owner", 60_000);
      const write = adminJournal(token);
      const entry = {
        action: "keys.list",
        account: null,
        actor: "member",
        outcome: "refused",
      } as const;
      const first = write(entry);
      assert.equal(
        yield* Effect.flip(
          sql.withTransaction(
            first.pipe(Effect.andThen(Effect.fail("rollback")))
          )
        ),
        "rollback"
      );
      const [row] = yield* sql<{
        missing: boolean;
      }>`SELECT to_regclass('pool_admin_audit') IS NULL AS missing`;
      assert.equal(row?.missing, true);
      yield* Effect.all([first, write(entry), write(entry)], {
        concurrency: "unbounded",
      });
      const entries =
        yield* sql`SELECT actor FROM pool_admin_audit WHERE outcome='refused'`;
      assert.equal(entries.length, 3);
    }).pipe(Effect.provide(postgres))
  );
});

test("a missing schema privilege refuses the first write and does not mark the journal ready", async () => {
  await Effect.runPromise(
    Effect.gen(function* deniedCreation() {
      const sql = yield* SqlClient.SqlClient;
      yield* createLeaseTable;
      const token = yield* acquire("example", "owner", 60_000);
      yield* sql`CREATE ROLE audit_writer`;
      yield* sql`REVOKE CREATE ON SCHEMA public FROM PUBLIC`;
      yield* sql`GRANT SELECT, UPDATE ON pool_leases TO audit_writer`;
      const write = adminJournal(token)({
        action: "keys.list",
        account: null,
        actor: "member",
        outcome: "refused",
      });
      const denied = yield* Effect.flip(
        sql.withTransaction(
          sql`SET LOCAL ROLE audit_writer`.pipe(Effect.andThen(write))
        )
      );
      assert.equal(denied._tag, "SqlError");
      if (denied._tag === "SqlError") {
        assert.equal(denied.reason._tag, "AuthorizationError");
      }
      yield* write;
      assert.equal((yield* sql`SELECT actor FROM pool_admin_audit`).length, 1);
    }).pipe(Effect.provide(postgres))
  );
});
