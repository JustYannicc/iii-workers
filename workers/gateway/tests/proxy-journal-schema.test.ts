import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import {
  acquire,
  createLeaseTable,
  release,
} from "iii-effect-adapters/generation";
import { test } from "vitest";

import { accountAudit } from "../src/proxy/account-audit.ts";
import { AccountBlocked } from "../src/proxy/account-blocked.ts";
import { liveHolds as countHolds } from "../src/routing/drain.ts";
import { account, arrange, run } from "./proxy-drain-fixture.ts";
import { createRouteState } from "./team-postgres.ts";

test("a vault intent must resolve beside the route state locked by liveHolds", async () => {
  await run(
    Effect.gen(function* schemaBoundary() {
      const { audit, calls, rows } = yield* arrange(false);
      const sql = yield* SqlClient.SqlClient;
      // Change resolution after startup so only a check at reservation can catch it.
      yield* sql`CREATE SCHEMA vault`;
      yield* sql`CREATE SCHEMA routing`;
      yield* sql`ALTER TABLE public.gateway_route_state SET SCHEMA routing`;
      yield* sql`ALTER TABLE public.pool_account_audit SET SCHEMA vault`;
      yield* sql`SET search_path TO vault, routing, public`;
      let swaps = 0;
      const change = audit.perform(
        account,
        "account.sign_in",
        Effect.sync(() => {
          swaps += 1;
          return "applied" as const;
        })
      );
      const result = yield* Effect.result(change);
      assert.equal(swaps, 0);
      assert.ok(
        result._tag === "Failure" && result.failure instanceof AccountBlocked
      );
      assert.equal(calls(), 0);
      assert.deepEqual(yield* rows, []);

      yield* sql`ALTER TABLE vault.pool_account_audit SET SCHEMA routing`;
      yield* change;
      assert.equal(swaps, 1);
      assert.deepEqual(yield* rows, [{ phase: "pending", outcome: "applied" }]);
    })
  );
});

test("a managed reservation refuses a shadow journal without writing either table", async () => {
  await run(
    Effect.gen(function* splitPath() {
      const { audit, calls } = yield* arrange(false);
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE SCHEMA shadow`;
      yield* sql`CREATE TABLE shadow.pool_account_audit (LIKE public.pool_account_audit INCLUDING ALL)`;
      yield* sql`SET search_path TO shadow, public`;
      let swaps = 0;
      const result = yield* Effect.result(
        audit.perform(
          account,
          "account.sign_in",
          Effect.sync(() => {
            swaps += 1;
            return "applied" as const;
          })
        )
      );
      assert.equal(calls(), 0);
      assert.equal(swaps, 0);
      assert.ok(
        result._tag === "Failure" && result.failure instanceof AccountBlocked
      );
      assert.deepEqual(yield* sql`SELECT * FROM shadow.pool_account_audit`, []);
      assert.deepEqual(yield* sql`SELECT * FROM public.pool_account_audit`, []);
    })
  );
});

test("a managed reservation refuses a shadow journal appearing after the route lock", async () => {
  await run(
    Effect.gen(function* lateShadow() {
      const { token, drain, calls } = yield* arrange(false);
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE SCHEMA shadow`;
      yield* sql`CREATE TABLE shadow.pool_account_audit (LIKE public.pool_account_audit INCLUDING ALL)`;
      const audit = yield* accountAudit(token, {
        ...drain,
        liveHolds: (lease, target) =>
          drain
            .liveHolds(lease, target)
            .pipe(
              Effect.tap(() => sql`SET LOCAL search_path TO shadow, public`)
            ),
      });
      const result = yield* Effect.result(
        audit.perform(account, "account.sign_in", Effect.die("unexpected swap"))
      );
      assert.equal(calls(), 1);
      assert.ok(
        result._tag === "Failure" && result.failure instanceof AccountBlocked
      );
      assert.deepEqual(yield* sql`SELECT * FROM shadow.pool_account_audit`, []);
      assert.deepEqual(yield* sql`SELECT * FROM public.pool_account_audit`, []);
    })
  );
});

test("a shadow appearing after reservation cannot redirect a phase, claim or availability read", async () => {
  await run(
    Effect.gen(function* shadowAfterLock() {
      const { token, drain, exclusions } = yield* arrange(false);
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE SCHEMA shadow`;
      yield* sql`CREATE TABLE shadow.pool_account_audit (LIKE public.pool_account_audit INCLUDING ALL)`;
      let locks = 0;
      const audit = yield* accountAudit(token, {
        ...drain,
        liveHolds: (lease, target) =>
          Effect.gen(function* poll() {
            const count = yield* countHolds(lease, target);
            locks += 1;
            if (locks === 2) {
              // The drain has committed. The next statement marks it pending.
              yield* sql`SET LOCAL search_path TO shadow, public`;
            }
            return count;
          }),
      });
      const swap = Effect.gen(function* applied() {
        assert.deepEqual(yield* exclusions, [
          { account, provider: "*", renewing: true },
        ]);
        yield* sql`SET search_path TO shadow, public`;
        return "applied" as const;
      });
      const digest = "c".repeat(64);
      yield* audit.perform(account, "refresh", swap, { step: "claim", digest });
      assert.equal(yield* audit.isAvailable(account), false);
      assert.deepEqual(
        yield* sql`SELECT phase FROM public.pool_account_audit`,
        [{ phase: "claimed" }]
      );
      yield* sql`SET search_path TO public`;
      assert.deepEqual(yield* exclusions, [
        { account, provider: "*", renewing: true },
      ]);
      yield* audit.perform(account, "refresh", swap, {
        step: "commit",
        digest,
      });
      assert.equal(yield* audit.isAvailable(account), true);
      assert.deepEqual(
        yield* sql`SELECT outcome FROM public.pool_account_audit`,
        [{ outcome: "applied" }]
      );
      assert.deepEqual(yield* sql`SELECT * FROM shadow.pool_account_audit`, []);
    })
  );
});

test("standalone setup, writes and recovery use the quoted lease schema regardless of route state", async () => {
  await run(
    Effect.gen(function* standaloneJournal() {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE SCHEMA "Lease.Schema"`;
      yield* sql`SET search_path TO "Lease.Schema", public`;
      yield* createLeaseTable;
      const token = yield* acquire(randomUUID(), randomUUID(), 60_000);
      yield* sql`CREATE SCHEMA shadow`;
      yield* sql`SET search_path TO shadow, "Lease.Schema", public`;
      yield* createRouteState;
      const audit = yield* accountAudit(token);
      yield* sql`CREATE TABLE shadow.pool_account_audit (LIKE "Lease.Schema".pool_account_audit INCLUDING ALL)`;
      yield* audit.perform(account, "refresh", Effect.succeed("applied"), {
        step: "claim",
        digest: "d".repeat(64),
      });
      assert.equal(yield* audit.isAvailable(account), false);
      yield* release(token);
      const next = yield* acquire(token.pool, randomUUID(), 60_000);
      const reopened = yield* accountAudit(next);
      assert.equal(yield* reopened.isAvailable(account), false);
      assert.deepEqual(
        yield* sql`SELECT phase,outcome FROM "Lease.Schema".pool_account_audit`,
        [{ phase: "claimed", outcome: "uncertain" }]
      );
      assert.deepEqual(yield* sql`SELECT * FROM shadow.pool_account_audit`, []);
    })
  );
});

test("managed startup refuses split lease and route schemas before creating or recovering a journal", async () => {
  await run(
    Effect.gen(function* splitStartup() {
      const sql = yield* SqlClient.SqlClient;
      yield* createLeaseTable;
      const first = yield* acquire(randomUUID(), randomUUID(), 60_000);
      yield* sql`CREATE SCHEMA routing`;
      yield* sql`SET search_path TO routing, public`;
      yield* createRouteState;
      const drain = {
        accounts: [account],
        liveHolds: countHolds,
        drainMs: 200,
      };
      const create = yield* Effect.result(accountAudit(first, drain));
      assert.ok(
        create._tag === "Failure" && create.failure instanceof AccountBlocked
      );
      assert.deepEqual(
        yield* sql`SELECT schemaname FROM pg_tables WHERE tablename='pool_account_audit'`,
        []
      );
      const standalone = yield* accountAudit(first);
      yield* standalone.perform(account, "refresh", Effect.succeed("applied"), {
        step: "claim",
        digest: "b".repeat(64),
      });
      yield* release(first);
      const next = yield* acquire(first.pool, randomUUID(), 60_000);
      const recover = yield* Effect.result(accountAudit(next, drain));
      assert.ok(
        recover._tag === "Failure" && recover.failure instanceof AccountBlocked
      );
      assert.deepEqual(
        yield* sql`SELECT phase,outcome FROM public.pool_account_audit`,
        [{ phase: "claimed", outcome: null }]
      );
      assert.deepEqual(
        yield* sql`SELECT schemaname FROM pg_tables WHERE tablename='pool_account_audit'`,
        [{ schemaname: "public" }]
      );
    })
  );
});
