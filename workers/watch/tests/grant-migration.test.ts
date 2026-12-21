// A store created before draining existed is brought to the current shape once, keeping its
// rows. Synthetic data only.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { afterAll, test } from "vitest";

import { beginGrantDrain } from "../src/grants/drain.ts";
import { GrantUnavailable } from "../src/grants/fence.ts";
import { findActiveGrantAttempt } from "../src/grants/store.ts";
import {
  account,
  arrangeRouting,
  drainInput,
  onCopy,
} from "./support/grant-routing.ts";
import { startPostgres } from "./support/pglite.ts";

const template = await startPostgres();
afterAll(async () => {
  await template.close();
});

// The table as the store created it before draining, owners and pools.
const before = [
  `CREATE TABLE watch_grant_attempts (
    attempt_id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL,
    grant_id TEXT NOT NULL,
    provider TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('prepared', 'started', 'pending_reconciliation', 'uncertain', 'reconciled', 'not_applied', 'quarantined')),
    created_at BIGINT NOT NULL,
    updated_at BIGINT NOT NULL,
    redemption_outcome TEXT CHECK (redemption_outcome IN ('accepted', 'rejected', 'uncertain')),
    reconciliation TEXT CHECK (reconciliation IN ('applied', 'not_applied', 'unknown')),
    quarantine_reason TEXT,
    before_state TEXT NOT NULL,
    expected_state TEXT NOT NULL,
    UNIQUE (provider, account_id, grant_id)
  )`,
  `CREATE UNIQUE INDEX watch_grant_one_active_per_account
    ON watch_grant_attempts (provider, account_id)
    WHERE state IN ('prepared', 'started', 'pending_reconciliation', 'uncertain', 'quarantined')`,
  `INSERT INTO watch_grant_attempts (attempt_id, account_id, grant_id, provider, state,
    created_at, updated_at, before_state, expected_state)
    VALUES ('finished', '${account}', 'grant-1', 'synthetic-provider', 'reconciled', 0, 0,
    '{"remainingGrantCount":1,"windows":[]}', '{"remainingGrantCount":0,"windows":[]}')`,
];

test("an old store is upgraded once, keeps its rows and takes the new rules", async () => {
  await onCopy(
    template,
    Effect.gen(function* upgrade() {
      const sql = yield* SqlClient.SqlClient;
      for (const statement of before) {
        yield* sql.unsafe(statement);
      }
      const routing = yield* arrangeRouting();
      const indexes = yield* sql<{ name: string }>`SELECT indexname AS name
        FROM pg_catalog.pg_indexes WHERE tablename = 'watch_grant_attempts'
        ORDER BY indexname`;
      assert.deepEqual(
        indexes.map(({ name }) => name),
        [
          "watch_grant_attempts_grant_once",
          "watch_grant_attempts_one_active",
          "watch_grant_attempts_pkey",
          "watch_grant_attempts_pool",
          "watch_grant_attempts_recovery",
        ]
      );
      const [active] = yield* sql<{
        definition: string;
      }>`SELECT indexdef AS definition
        FROM pg_catalog.pg_indexes WHERE indexname = 'watch_grant_attempts_one_active'`;
      assert.match(active?.definition ?? "", /\(pool, account_id\) WHERE/u);
      const [once] = yield* sql<{
        definition: string;
      }>`SELECT indexdef AS definition
        FROM pg_catalog.pg_indexes WHERE indexname = 'watch_grant_attempts_grant_once'`;
      assert.match(
        once?.definition ?? "",
        /\(pool, provider, account_id, grant_id\) WHERE/u
      );
      const [kept] = yield* sql<{ state: string }>`SELECT state
        FROM watch_grant_attempts WHERE attempt_id = 'finished'`;
      assert.equal(kept?.state, "reconciled");
      // The same grant id under the old plain key now drains in a pool.
      const begun = yield* beginGrantDrain(
        routing.lease(),
        routing.drain,
        drainInput("again", "grant-1")
      );
      assert.equal(begun.created, true);
      assert.equal(
        (yield* findActiveGrantAttempt(routing.pool, account))?.state,
        "draining"
      );
      // A draining row needs an owner and a bound.
      const unowned = yield* Effect.exit(
        sql`INSERT INTO watch_grant_attempts (attempt_id, account_id, grant_id, provider,
          state, created_at, updated_at, before_state, expected_state)
          VALUES ('x', 'slot-b', 'g', 'p', 'draining', 0, 0, '{}', '{}')`
      );
      assert.equal(unowned._tag, "Failure");
    })
  );
});

test("an active row from before owners keeps every pool's routing closed", async () => {
  await onCopy(
    template,
    Effect.gen(function* orphan() {
      const sql = yield* SqlClient.SqlClient;
      for (const statement of before) {
        yield* sql.unsafe(statement);
      }
      yield* sql`UPDATE watch_grant_attempts SET state = 'uncertain'`;
      const failure = yield* Effect.flip(arrangeRouting());
      assert.ok(failure instanceof GrantUnavailable);
      assert.equal(failure.reason, "store");
    })
  );
});
