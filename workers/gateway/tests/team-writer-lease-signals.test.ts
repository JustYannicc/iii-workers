import assert from "node:assert/strict";

import { Clock, Deferred, Effect, Fiber } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { waitFor } from "iii-effect";
import { WriterLifetime } from "iii-effect-adapters/pool-runtime";
import { test } from "vitest";

import type { PoolService } from "../src/team/managed-service.ts";
import { runTeam, statusHolder } from "../src/team/runtime.ts";
import { WriterSignals } from "../src/team/writer-signals.ts";
import { postgres } from "./team-postgres.ts";
import { configFor, directory, vaultFixture } from "./team-vault-fixture.ts";
import { collectSignals } from "./writer-signals.ts";

test.each([
  "freshness_expired",
  "lease_lost",
  "renewal_unconfirmed",
  "writer_defect",
  "release_unconfirmed",
  "resumed",
] as const)(
  "the managed writer reports %s at the fault boundary",
  async (cause) => {
    await Effect.runPromise(
      Effect.gen(function* exercise() {
        const config = {
          ...configFor(yield* directory),
          ttlMs: 30_000,
          renewMs: 5000,
          pauseMs: cause === "renewal_unconfirmed" ? 0 : 10_000,
        };
        const { backend } = yield* vaultFixture;
        const sql = yield* SqlClient.SqlClient;
        const scheduler = yield* TestClock.make();
        const elapsed = yield* TestClock.make();
        const observed = yield* Deferred.make<Parameters<PoolService>[0]>();
        const { signals, faults } = collectSignals();
        const atWatchdog: string[][] = [];
        const service = yield* Effect.forkChild(
          runTeam(
            config,
            () => Effect.succeed(Effect.never),
            statusHolder(),
            new Set(),
            (owner) => Deferred.succeed(observed, owner).pipe(Effect.asVoid),
            sql
          ).pipe(
            Effect.scoped,
            Effect.provide(backend),
            Effect.provideService(WriterSignals, signals),
            Effect.provideService(WriterLifetime, {
              confirmed: () => {},
              fault: () => {
                atWatchdog.push([...faults]);
              },
            }),
            Effect.provideService(Clock.Clock, {
              ...scheduler,
              monotonicTimeNanos: elapsed.monotonicTimeNanos,
              monotonicTimeNanosUnsafe: () =>
                elapsed.monotonicTimeNanosUnsafe(),
            })
          )
        );
        const owner = yield* Effect.raceFirst(
          Deferred.await(observed),
          Fiber.join(service)
        );
        assert.deepEqual(faults, []);
        if (cause === "release_unconfirmed") {
          yield* sql`CREATE FUNCTION refuse_release() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN RAISE EXCEPTION 'release refused'; END $$`;
          yield* sql`CREATE CONSTRAINT TRIGGER refuse_release AFTER UPDATE ON pool_leases
            DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION refuse_release()`;
          yield* Fiber.interrupt(service);
          assert.equal(owner.isStopped(), true);
          assert.deepEqual(faults, ["writer_defect"]);
          assert.deepEqual(atWatchdog, [["writer_defect"]]);
          return;
        }
        if (cause === "freshness_expired") {
          yield* elapsed.adjust(25_000);
        } else if (cause === "lease_lost") {
          yield* sql`UPDATE pool_leases SET generation=generation+1 WHERE pool=${config.pool}`;
        } else {
          yield* sql`CREATE FUNCTION fail_renewal() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN RAISE EXCEPTION 'renewal refused' USING ERRCODE = TG_ARGV[0]; END $$`;
          yield* cause === "writer_defect"
            ? sql`CREATE TRIGGER fail BEFORE UPDATE ON pool_leases FOR EACH ROW EXECUTE FUNCTION fail_renewal('42501')`
            : sql`CREATE TRIGGER fail BEFORE UPDATE ON pool_leases FOR EACH ROW EXECUTE FUNCTION fail_renewal('40001')`;
        }
        yield* scheduler.adjust(5000);
        if (cause === "resumed") {
          yield* waitFor("renewal suspended", () => !owner.fresh());
          assert.deepEqual(faults, []);
          assert.equal(owner.isStopped(), false);
          yield* sql`DROP TRIGGER fail ON pool_leases`;
          yield* scheduler.adjust(250);
          yield* waitFor("same generation resumed", owner.fresh);
          assert.deepEqual(faults, []);
          assert.deepEqual(atWatchdog, []);
          yield* Fiber.interrupt(service);
          return;
        }
        yield* Fiber.await(service);
        assert.equal(owner.isStopped(), true);
        assert.deepEqual(atWatchdog, [[cause]]);
        assert.equal(signals.fault("settlement_failed"), false);
        assert.deepEqual(faults, [cause]);
      }).pipe(Effect.scoped, Effect.provide(postgres))
    );
  }
);
