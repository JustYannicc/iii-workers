// The managed runtime with Watch's grant coordinator, through the real router
// and routing's own `liveHolds`. PGlite has one connection: these prove the
// order of commits, not lock timing (tests/grant-drain-live.ts does that).
import assert from "node:assert/strict";

import { Deferred, Effect, Fiber } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { acquire, release } from "iii-effect-adapters/generation";
import { test } from "vitest";
import {
  abandonGrantAttempt,
  drainGrantAttempt,
  migrateGrantStore,
} from "watch/grants";

import { accountAudit } from "../src/proxy/account-audit.ts";
import { DrainTimeout } from "../src/proxy/account-drain.ts";
import { GrantBlocked } from "../src/proxy/grant-check.ts";
import { SWEEP_MS, wireGrants } from "../src/team/grant-wiring.ts";
import { account, arrange, grantInput, run } from "./team-grant-fixture.ts";

const capacity = <A, E extends { readonly reason?: unknown }, R>(
  admit: Effect.Effect<A, E, R>
) => Effect.flip(admit).pipe(Effect.map((failure) => failure.reason));

test.each([
  ["grant", "settled"],
  ["vault", "settled"],
  ["grant", "timeout"],
  ["vault", "timeout"],
] as const)(
  "%s opens first and keeps the other writer and admissions out until %s",
  async (first, ending) => {
    await run(
      Effect.gen(function* bothDrains() {
        const fixture = yield* arrange(true);
        const { router, principal, admit, audit, grants, token, sql, pool } =
          fixture;
        assert.ok(grants.drain);
        const live = yield* admit;
        yield* router.checkDispatch(live, principal, "version");
        let swaps = 0;
        const vault = audit.perform(
          account,
          "account.sign_in",
          Effect.sync(() => {
            swaps += 1;
            return "applied" as const;
          })
        );
        const grant = drainGrantAttempt(
          token,
          grants.drain,
          grantInput("a"),
          Date.now
        );
        const checkHold = Effect.gen(function* held() {
          assert.equal(yield* capacity(admit), "capacity");
          assert.equal(yield* fixture.holds, 1);
          assert.equal(swaps, 0);
        });
        if (first === "grant") {
          const fiber = yield* Effect.forkChild(grant);
          yield* TestClock.adjust(50);
          assert.deepEqual(yield* fixture.attempts, [{ state: "draining" }]);
          const refused = yield* Effect.flip(vault);
          assert.ok(refused instanceof GrantBlocked);
          assert.equal(refused.reason, "grant_open");
          assert.deepEqual(yield* fixture.journal, []);
          yield* checkHold;
          if (ending === "timeout") {
            yield* sql`UPDATE watch_grant_attempts
              SET drain_deadline = pg_catalog.clock_timestamp() WHERE pool = ${pool}`;
            yield* TestClock.adjust(50);
          }
          yield* router.finish(live, { kind: "completed" });
          yield* TestClock.adjust(50);
          const result = yield* Fiber.join(fiber);
          if (ending === "settled") {
            assert.equal(result.kind, "prepared");
            assert.equal(yield* capacity(admit), "capacity");
            assert.ok((yield* Effect.flip(vault)) instanceof GrantBlocked);
            yield* abandonGrantAttempt(token, result.attempt, 1);
          } else {
            assert.equal(result.kind, "abandoned");
          }
          yield* vault;
        } else {
          const fiber = yield* Effect.forkChild(Effect.result(vault));
          yield* TestClock.adjust(50);
          assert.deepEqual(yield* fixture.journal, [
            { phase: "draining", outcome: null },
          ]);
          assert.equal((yield* Effect.flip(grant)).reason, "swap_open");
          assert.deepEqual(yield* fixture.attempts, []);
          yield* checkHold;
          if (ending === "timeout") {
            yield* TestClock.adjust(fixture.vaultDrain.drainMs);
          }
          yield* router.finish(live, { kind: "completed" });
          yield* TestClock.adjust(50);
          const result = yield* Fiber.join(fiber);
          if (ending === "timeout") {
            assert.ok(
              result._tag === "Failure" &&
                result.failure instanceof DrainTimeout
            );
            assert.deepEqual(yield* fixture.journal, [
              { phase: "abandoned", outcome: "abandoned" },
            ]);
          } else {
            assert.equal(result._tag, "Success");
          }
          const prepared = yield* grant;
          assert.equal(prepared.kind, "prepared");
          yield* abandonGrantAttempt(token, prepared.attempt, 1);
        }
        assert.equal(swaps, first === "vault" && ending === "timeout" ? 0 : 1);
        assert.deepEqual(yield* fixture.attempts, [{ state: "abandoned" }]);
        assert.equal((yield* admit).account, account);
      })
    );
  }
);

test("a refresh claim and a prepared grant each exclude the other until released", async () => {
  await run(
    Effect.gen(function* refreshClaim() {
      const { audit, grants, token, attempts, journal, sql, pool } =
        yield* arrange(true);
      assert.ok(grants.drain);
      const grant = drainGrantAttempt(
        token,
        grants.drain,
        grantInput("refresh"),
        Date.now
      );
      const refresh = (step: "claim" | "commit") =>
        audit.perform(account, "refresh", Effect.succeed("applied"), {
          step,
          digest: "a".repeat(64),
        });
      yield* refresh("claim");
      assert.equal((yield* Effect.flip(grant)).reason, "swap_open");
      assert.deepEqual(yield* attempts, []);
      yield* refresh("commit");
      const result = yield* grant;
      assert.equal(result.kind, "prepared");
      const refused = yield* Effect.flip(refresh("claim"));
      assert.ok(refused instanceof GrantBlocked);
      assert.equal(refused.reason, "grant_open");
      assert.deepEqual(yield* journal, [
        { phase: "pending", outcome: "applied" },
      ]);
      // A claim and an attempt could coexist before mutual exclusion.
      yield* sql`INSERT INTO pool_account_audit(id,pool,generation,account,operation,phase,claim_digest)
      VALUES (gen_random_uuid(),${pool},${token.generation},${account},'refresh','claimed',${"a".repeat(64)})`;
      const commit = yield* Effect.flip(refresh("commit"));
      assert.ok(commit instanceof GrantBlocked);
      assert.equal(commit.reason, "grant_open");
      yield* abandonGrantAttempt(token, result.attempt, 1);
      yield* refresh("commit");
    })
  );
});

test("a pool without a grant store routes on the journal alone and creates no store", async () => {
  await run(
    Effect.gen(function* noStore() {
      const { admit, grants, sql, router, audit } = yield* arrange(false);
      const swap = audit.perform(
        account,
        "account.sign_in",
        Effect.succeed("applied")
      );
      yield* swap;
      assert.equal(grants.feed, undefined);
      assert.equal(grants.drain, undefined);
      assert.ok(grants.admissionCheck);
      const ticket = yield* admit;
      assert.equal(ticket.account, account);
      yield* router.finish(ticket, { kind: "never_dispatched" });
      const [created] = yield* sql<{ created: boolean }>`SELECT
        pg_catalog.to_regclass('watch_grant_attempts') IS NOT NULL
        OR pg_catalog.to_regclass('watch_grant_feed') IS NOT NULL AS created`;
      assert.equal(created?.created, false);
      yield* grants.restored;
      // A store appearing under a runtime that started without one closes
      // admission and readiness until a restart takes it up.
      yield* sql`CREATE SCHEMA elsewhere`;
      yield* sql`CREATE TABLE elsewhere.watch_grant_attempts(attempt_id text)`;
      assert.equal(yield* Effect.isFailure(admit), true);
      assert.equal(yield* Effect.isFailure(grants.restored), true);
      const refused = yield* Effect.flip(swap);
      assert.ok(refused instanceof GrantBlocked);
      assert.equal(refused.reason, "store_unavailable");
    })
  );
});

test("with a grant store the runtime starts, admits and reads the feed under this generation", async () => {
  await run(
    Effect.gen(function* withStore() {
      const { admit, grants, sql, pool, token, router } = yield* arrange(true);
      assert.equal(grants.admissionCheck, undefined);
      assert.equal(grants.drain?.drainMs, 87_654);
      yield* grants.restored;
      const ticket = yield* admit;
      assert.equal(ticket.account, account);
      yield* router.finish(ticket, { kind: "never_dispatched" });
      const [mark] = yield* sql<{ generation: string }>`SELECT
        generation::text AS generation FROM watch_grant_feed WHERE pool = ${pool}`;
      assert.equal(Number(mark?.generation), token.generation);
    })
  );
});

test("the store is migrated before routing initializes", async () => {
  await run(
    Effect.gen(function* migrated() {
      // A store from before the feed table: present, but routing would
      // refuse it without the migration.
      const { admit } = yield* arrange(
        true,
        Effect.gen(function* olderStore() {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`DROP TABLE watch_grant_feed`;
        })
      );
      assert.equal((yield* admit).account, account);
    })
  );
});

test.each(["attempts", "journal"] as const)(
  "takeover cannot replace a missing %s table with an empty one",
  async (missing) => {
    await run(
      Effect.gen(function* takeover() {
        const { pool, token, grants, audit, sql } = yield* arrange(true);
        assert.ok(grants.drain);
        if (missing === "attempts") {
          yield* drainGrantAttempt(
            token,
            grants.drain,
            grantInput("lost"),
            Date.now
          );
          yield* sql`UPDATE watch_grant_attempts SET state='started' WHERE pool=${pool}`;
          yield* sql`ALTER TABLE watch_grant_attempts RENAME TO moved`;
        } else {
          yield* audit.perform(account, "refresh", Effect.succeed("applied"), {
            step: "claim",
            digest: "a".repeat(64),
          });
          yield* sql`DROP TABLE pool_account_audit`;
        }
        yield* release(token);
        const next = yield* acquire(pool, "replacement", 60_000);
        const failed = yield* Effect.isFailure(
          wireGrants(next, { accounts: [account], drainMs: 5000 })
        );
        assert.equal(failed, true);
        const table =
          missing === "attempts"
            ? "watch_grant_attempts"
            : "pool_account_audit";
        const [row] = yield* sql<{
          gone: boolean;
        }>`SELECT pg_catalog.to_regclass(${table}) IS NULL AS gone`;
        assert.equal(row?.gone, true);
      })
    );
  }
);

test.each([false, true])(
  "a writer without grants cannot lose a claim at journal bootstrap (install grants on restart: %s)",
  async (install) => {
    await run(
      Effect.gen(function* bootstrap() {
        const { pool, token, audit, sql, vaultDrain } = yield* arrange(false);
        yield* audit.perform(account, "refresh", Effect.succeed("applied"), {
          step: "claim",
          digest: "a".repeat(64),
        });
        yield* release(token);
        yield* sql`DROP TABLE pool_account_audit`;
        if (install) {
          yield* migrateGrantStore;
        }
        const next = yield* acquire(pool, "replacement", 60_000);
        const grants = yield* wireGrants(next, vaultDrain);
        const restored = accountAudit(next, {
          ...vaultDrain,
          grantPhases: grants.phases,
        });
        assert.equal(yield* Effect.isFailure(restored), true);
        const [row] = yield* sql<{
          gone: boolean;
        }>`SELECT pg_catalog.to_regclass('pool_account_audit') IS NULL AS gone`;
        assert.equal(row?.gone, true);
      })
    );
  }
);

test("routing refuses when either the journal or the grant feed cannot answer", async () => {
  await run(
    Effect.gen(function* eitherSource() {
      const grantSide = yield* arrange(true);
      // The feed's table gone: Watch's source refuses, so routing does.
      yield* grantSide.sql`ALTER TABLE watch_grant_feed RENAME TO watch_grant_feed_moved`;
      assert.equal(yield* capacity(grantSide.admit), "unavailable");
      assert.equal(yield* Effect.isFailure(grantSide.grants.restored), true);
      yield* grantSide.sql`ALTER TABLE watch_grant_feed_moved RENAME TO watch_grant_feed`;
      assert.equal((yield* grantSide.admit).account, account);
      yield* grantSide.sql`ALTER TABLE watch_grant_attempts RENAME TO moved`;
      const refused = yield* Effect.flip(
        grantSide.audit.perform(
          account,
          "account.retire",
          Effect.succeed("applied")
        )
      );
      assert.ok(refused instanceof GrantBlocked);
      assert.equal(refused.reason, "store_unavailable");
      assert.deepEqual(yield* grantSide.journal, []);
    })
  );
  await run(
    Effect.gen(function* journalSide() {
      const { admit, sql, token, grants } = yield* arrange(true);
      assert.ok(grants.drain);
      yield* sql`ALTER TABLE pool_account_audit RENAME TO pool_account_audit_moved`;
      assert.equal(yield* capacity(admit), "unavailable");
      const failure = yield* Effect.flip(
        drainGrantAttempt(token, grants.drain, grantInput("a"), Date.now)
      );
      assert.equal(failure.reason, "routing");
    })
  );
});

test("a grant store outside the route state's schema refuses startup", async () => {
  await run(
    Effect.gen(function* misplaced() {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE SCHEMA elsewhere`;
      yield* sql`CREATE TABLE elsewhere.watch_grant_decisions(decision_id text)`;
      const token = { pool: "pool", generation: 1, owner: "owner" };
      const refused = yield* Effect.flip(
        wireGrants(token, { accounts: [account], drainMs: 90_000 })
      );
      assert.equal(refused._tag, "GrantsUnavailable");
      const [created] = yield* sql<{ created: boolean }>`SELECT
        pg_catalog.to_regclass('public.watch_grant_attempts') IS NOT NULL AS created`;
      assert.equal(created?.created, false);
    })
  );
});

test("the sweep runs each pass through the runtime's run, outlives a defect and stops when the runtime stops", async () => {
  await run(
    Effect.gen(function* sweepStops() {
      const { grants } = yield* arrange(true);
      const stop = yield* Deferred.make<undefined>();
      let runs = 0;
      const sweeping = yield* Effect.forkChild(
        grants.sweep({
          // The first pass dies; the loop must carry on.
          run: (body) =>
            Effect.suspend(() => {
              runs += 1;
              return runs === 1 ? Effect.die("first pass") : body;
            }),
          stopped: Deferred.await(stop),
        })
      );
      const passes = (n: number) =>
        Effect.gen(function* awaitPasses() {
          yield* TestClock.adjust(SWEEP_MS);
          for (;;) {
            if (runs >= n) {
              return;
            }
            yield* Effect.yieldNow;
          }
        });
      yield* passes(1);
      yield* passes(2);
      yield* Deferred.succeed(stop, undefined);
      yield* Fiber.join(sweeping);
      yield* TestClock.adjust(SWEEP_MS * 2);
      assert.equal(runs, 2);
    })
  );
});
