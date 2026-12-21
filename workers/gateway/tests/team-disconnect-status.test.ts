// What an administrator reads back after a disconnect: the audit table takes
// the new action on a database created by an earlier release, and status
// names the account's state in the order a reader needs it.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { acquire, createLeaseTable } from "iii-effect-adapters/generation";
import { test } from "vitest";

import { accountAudit } from "../src/proxy/account-audit.ts";
import { adminJournal } from "../src/team/managed-admin-audit.ts";
import { journalState } from "../src/team/managed-sign-in-status.ts";
import { postgres } from "./team-postgres.ts";

test("an audit table from the previous release takes a disconnect row", async () => {
  await Effect.runPromise(
    Effect.gen(function* upgraded() {
      const sql = yield* SqlClient.SqlClient;
      yield* createLeaseTable;
      const token = yield* acquire("example", "owner", 60_000);
      // As the previous release created it.
      yield* sql`CREATE TABLE pool_admin_audit (
    pool text NOT NULL,
    actor text NOT NULL,
    action text NOT NULL CHECK (action IN ('keys.list','keys.revoke',
      'sign-in.start','sign-in.complete','sign-in.status',
      'models.read','models.set-enabled')),
    account text,
    outcome text NOT NULL CHECK (outcome IN ('ok','refused','blocked','uncertain')),
    at timestamptz NOT NULL DEFAULT clock_timestamp()
  )`;
      const write = adminJournal(token);
      yield* write({
        action: "accounts.disconnect",
        actor: "admin",
        account: "one",
        outcome: "ok",
      });
      yield* write({
        action: "keys.list",
        actor: "admin",
        account: null,
        outcome: "refused",
      });
      assert.deepEqual(
        yield* sql`SELECT action,outcome FROM pool_admin_audit ORDER BY at`,
        [
          { action: "accounts.disconnect", outcome: "ok" },
          { action: "keys.list", outcome: "refused" },
        ]
      );
    }).pipe(Effect.provide(postgres))
  );
});

test("status reads disconnecting first, then uncertain, pending and an administrator's disconnect", async () => {
  await Effect.runPromise(
    Effect.gen(function* precedence() {
      const sql = yield* SqlClient.SqlClient;
      yield* createLeaseTable;
      const pool = randomUUID();
      const token = yield* acquire(pool, randomUUID(), 60_000);
      yield* accountAudit(token);
      const state = journalState(token, "one");
      const row = (phase: string, operation: string, outcome: string | null) =>
        sql`INSERT INTO pool_account_audit
          (id,pool,generation,account,operation,phase,outcome,resolved_at,disconnect_actor)
          VALUES (${randomUUID()},${pool},${token.generation},'one',${operation},${phase},
            ${outcome},${outcome === null ? null : new Date()},
            ${operation === "account.retire" ? "admin" : null})`;
      assert.equal(yield* state, "absent");
      yield* row("disconnected", "account.retire", "applied");
      assert.equal(yield* state, "admin_disconnected");
      // A sign-in under way after the disconnect is what status says.
      yield* row("pending", "account.sign_in", null);
      assert.equal(yield* state, "pending");
      yield* sql`UPDATE pool_account_audit SET outcome='uncertain',resolved_at=now()
        WHERE operation='account.sign_in'`;
      assert.equal(yield* state, "uncertain");
      // A new hold outranks everything; the previous release may have marked
      // it uncertain at its own startup.
      yield* sql`UPDATE pool_account_audit SET reconciled_at=now()
        WHERE operation='account.sign_in'`;
      yield* row("disconnecting", "account.retire", "uncertain");
      assert.equal(yield* state, "disconnecting");
    }).pipe(Effect.provide(postgres))
  );
});
