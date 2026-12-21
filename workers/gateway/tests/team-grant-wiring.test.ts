// The managed runtime with Watch's grant coordinator, through the real router
// and routing's own `liveHolds`. PGlite has one connection: these prove the
// order of commits, not lock timing (tests/grant-drain-live.ts does that).
import assert from "node:assert/strict";

import { Deferred, Effect, Fiber } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { test } from "vitest";
import { abandonGrantAttempt, drainGrantAttempt } from "watch/grants";

import { DrainTimeout } from "../src/proxy/account-drain.ts";
import { SWEEP_MS, wireGrants } from "../src/team/grant-wiring.ts";
import { account, arrange, grantInput, run } from "./team-grant-fixture.ts";

const capacity = <A, E extends { readonly reason?: unknown }, R>(
  admit: Effect.Effect<A, E, R>
) => Effect.flip(admit).pipe(Effect.map((failure) => failure.reason));

// Forks two drains in order, letting the first take its first step alone.
const forkInOrder = <A, B, E, F, R, S>(
  one: Effect.Effect<A, E, R>,
  two: Effect.Effect<B, F, S>
) =>
  Effect.gen(function* forkBoth() {
    const early = yield* Effect.forkChild(one);
    yield* TestClock.adjust(50);
    const late = yield* Effect.forkChild(two);
    yield* TestClock.adjust(50);
    return [early, late] as const;
  });

test.each([
  ["grant first", "settled"],
  ["vault first", "settled"],
  ["grant first", "vault times out"],
  ["vault first", "grant times out"],
] as const)(
  "a grant drain and a vault drain on one account never let an admission in and each ends (%s, %s)",
  async (order, ending) => {
    await run(
      Effect.gen(function* bothDrains() {
        const fixture = yield* arrange(true);
        const { router, principal, admit, audit, grants, token, sql, pool } =
          fixture;
        assert.ok(grants.drain);
        const live = yield* admit;
        yield* router.checkDispatch(live, principal, "version");
        let swaps = 0;
        const swap = Effect.sync(() => {
          swaps += 1;
          return "applied" as const;
        });
        const vault = Effect.result(
          audit.perform(account, "account.sign_in", swap)
        );
        const grant = Effect.result(
          drainGrantAttempt(token, grants.drain, grantInput("a"), Date.now)
        );
        const [grantFiber, vaultFiber] =
          order === "grant first"
            ? yield* forkInOrder(grant, vault)
            : yield* forkInOrder(vault, grant).pipe(
                Effect.map(([v, g]) => [g, v] as const)
              );
        assert.deepEqual(yield* fixture.journal, [
          { phase: "draining", outcome: null },
        ]);
        assert.deepEqual(yield* fixture.attempts, [{ state: "draining" }]);
        // While both drain, every admission refuses and no hold commits.
        for (let i = 0; i < 3; i += 1) {
          assert.equal(yield* capacity(admit), "capacity");
          yield* TestClock.adjust(50);
        }
        assert.equal(yield* fixture.holds, 1);
        assert.equal(swaps, 0);

        if (ending === "settled") {
          yield* router.finish(live, { kind: "completed" });
          yield* TestClock.adjust(50);
          const vaultEnd = yield* Fiber.join(vaultFiber);
          const grantEnd = yield* Fiber.join(grantFiber);
          assert.equal(vaultEnd._tag, "Success");
          assert.equal(swaps, 1);
          assert.ok(grantEnd._tag === "Success");
          assert.equal(grantEnd.success.kind, "prepared");
          // Prepared still keeps the account out; no redemption is wired,
          // so the attempt is given up.
          assert.equal(yield* capacity(admit), "capacity");
          yield* abandonGrantAttempt(token, grantEnd.success.attempt, 1);
        } else if (ending === "vault times out") {
          yield* TestClock.adjust(fixture.vaultDrain.drainMs);
          const vaultEnd = yield* Fiber.join(vaultFiber);
          assert.ok(
            vaultEnd._tag === "Failure" &&
              vaultEnd.failure instanceof DrainTimeout
          );
          assert.deepEqual(yield* fixture.journal, [
            { phase: "abandoned", outcome: "abandoned" },
          ]);
          // The grant's draining row alone still keeps the account out.
          assert.equal(yield* capacity(admit), "capacity");
          assert.deepEqual(yield* fixture.attempts, [{ state: "draining" }]);
          // Its bound passes on the database's clock.
          yield* sql`UPDATE watch_grant_attempts
            SET drain_deadline = pg_catalog.clock_timestamp() WHERE pool = ${pool}`;
          yield* TestClock.adjust(50);
          const grantEnd = yield* Fiber.join(grantFiber);
          assert.ok(grantEnd._tag === "Success");
          assert.equal(grantEnd.success.kind, "abandoned");
          assert.equal(swaps, 0);
        } else {
          yield* sql`UPDATE watch_grant_attempts
            SET drain_deadline = pg_catalog.clock_timestamp() WHERE pool = ${pool}`;
          yield* TestClock.adjust(50);
          const grantEnd = yield* Fiber.join(grantFiber);
          assert.ok(grantEnd._tag === "Success");
          assert.equal(grantEnd.success.kind, "abandoned");
          // The vault's draining row alone still keeps the account out.
          assert.equal(yield* capacity(admit), "capacity");
          assert.equal(yield* fixture.holds, 1);
          yield* router.finish(live, { kind: "completed" });
          yield* TestClock.adjust(50);
          assert.equal((yield* Fiber.join(vaultFiber))._tag, "Success");
          assert.equal(swaps, 1);
        }
        assert.deepEqual(yield* fixture.attempts, [{ state: "abandoned" }]);
        const next = yield* admit;
        assert.equal(next.account, account);
      })
    );
  }
);

test("a pool without a grant store routes on the journal alone and creates no store", async () => {
  await run(
    Effect.gen(function* noStore() {
      const { admit, grants, sql, router } = yield* arrange(false);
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
    })
  );
  await run(
    Effect.gen(function* journalSide() {
      const { admit, sql } = yield* arrange(true);
      yield* sql`ALTER TABLE pool_account_audit RENAME TO pool_account_audit_moved`;
      assert.equal(yield* capacity(admit), "unavailable");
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
