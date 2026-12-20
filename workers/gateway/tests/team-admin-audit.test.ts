import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { acquire, createLeaseTable } from "iii-effect-adapters/generation";
import { test } from "vitest";

import { adminJournal, recordOutcome } from "../src/team/admin-audit.ts";
import { postgres } from "./team-postgres.ts";

test("administrator audit records outcomes without private inputs and leaves effective changes to Routing", async () => {
  await Effect.runPromise(
    Effect.gen(function* check() {
      const actor = randomUUID();
      const canary = randomUUID();
      yield* createLeaseTable;
      const token = yield* acquire(randomUUID(), randomUUID(), 60_000);
      const run = Effect.runPromiseWith(
        yield* Effect.context<SqlClient.SqlClient>()
      );
      const write = yield* adminJournal(token);
      const record = (path: string, status: number, revision = 1) =>
        Effect.promise(async () => {
          await recordOutcome(
            async (entry) => {
              await run(write(entry));
            },
            actor,
            path,
            { account: "slot", callback: canary, model: canary, revision: 1 },
            { status, body: { revision, url: canary } }
          );
        });
      yield* record("/pool/v1/sign-in/status", 200);
      yield* record("/pool/v1/sign-in/start", 200);
      yield* record("/pool/v1/sign-in/complete", 502);
      yield* record("/pool/v1/models/policy", 200);
      yield* record("/pool/v1/models/set-enabled", 403);
      yield* record("/pool/v1/models/set-enabled", 409);
      yield* record("/pool/v1/models/set-enabled", 200);
      yield* record("/pool/v1/models/set-enabled", 200, 2);
      yield* record("/access/v1/keys/list", 403);
      yield* record("/access/v1/keys/revoke", 403);
      const sql = yield* SqlClient.SqlClient;
      const rows = yield* sql<{
        actor: string;
        action: string;
        account: string | null;
        outcome: string;
        timed: boolean;
      }>`SELECT actor,action,account,outcome, at IS NOT NULL AS timed FROM pool_admin_audit ORDER BY at,ctid`;
      assert.ok(rows.every((row) => row.actor === actor && row.timed));
      assert.ok(!JSON.stringify(rows).includes(canary));
      assert.deepEqual(
        rows.map(({ action, account, outcome }) => [action, account, outcome]),
        [
          ["sign-in.status", "slot", "ok"],
          ["sign-in.start", "slot", "ok"],
          ["sign-in.complete", "slot", "uncertain"],
          ["models.read", null, "ok"],
          ["models.set-enabled", null, "refused"],
          ["models.set-enabled", null, "blocked"],
          ["models.set-enabled", null, "ok"],
          ["keys.list", null, "refused"],
          ["keys.revoke", null, "refused"],
        ]
      );
    }).pipe(Effect.provide(postgres))
  );
});

test("prior sign-in authorizations migrate once with unknown outcomes", async () => {
  await Effect.runPromise(
    Effect.gen(function* migrate() {
      yield* createLeaseTable;
      const token = yield* acquire(randomUUID(), randomUUID(), 60_000);
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE pool_sign_in_audit(pool text NOT NULL,actor text NOT NULL,action text NOT NULL CHECK(action IN ('start','complete')),occurred_at timestamptz NOT NULL DEFAULT clock_timestamp())`;
      yield* sql`INSERT INTO pool_sign_in_audit(pool,actor,action) VALUES(${token.pool},'opaque','start')`;
      yield* adminJournal(token);
      yield* adminJournal(token);
      assert.deepEqual(
        yield* sql`SELECT actor,action,outcome,account,at IS NOT NULL AS timed FROM pool_admin_audit`,
        [
          {
            actor: "opaque",
            action: "sign-in.start",
            outcome: "uncertain",
            account: null,
            timed: true,
          },
        ]
      );
    }).pipe(Effect.provide(postgres))
  );
});
