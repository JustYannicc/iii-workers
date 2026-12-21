// The managed runtime's own `recover` with a grant store: it starts, the
// router reads the feed, an older generation's attempts are recovered, and
// expired drains are swept only through the runtime's `run`.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Clock, Deferred, Effect } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { startRuntime } from "iii-effect-adapters/pool-runtime";
import { test } from "vitest";
import { migrateGrantStore } from "watch/grants";

import { SWEEP_MS } from "../src/team/grant-wiring.ts";
import { recover } from "../src/team/managed-recovery.ts";
import { postgres } from "./team-postgres.ts";
import { configFor, directory, vaultFixture } from "./team-vault-fixture.ts";

const insertAttempt = (
  pool: string,
  generation: number,
  slot: string,
  state: string,
  deadline: "past" | "future"
) =>
  Effect.gen(function* insert() {
    const sql = yield* SqlClient.SqlClient;
    const id = randomUUID();
    yield* sql`INSERT INTO watch_grant_attempts (
        attempt_id, pool, generation, account_id, grant_id, provider, state,
        created_at, updated_at, drain_deadline, before_state, expected_state
      ) VALUES (
        ${id}, ${pool}, ${generation}, ${slot}, ${`grant-${id}`}, 'synthetic-provider',
        ${state}, 0, 0,
        pg_catalog.clock_timestamp() + ${deadline === "past" ? -1000 : 60_000}::bigint
          * interval '1 millisecond',
        '{"remainingGrantCount":1,"windows":[]}', '{"remainingGrantCount":0,"windows":[]}'
      )`;
    return id;
  });

// Waits for a condition the runtime reaches on its own, without a fixed sleep.
const until = <E, R>(condition: Effect.Effect<boolean, E, R>) =>
  Effect.gen(function* poll() {
    while (!(yield* condition)) {
      yield* Effect.yieldNow;
    }
  });

test("recover starts a pool with a grant store, recovers older attempts and sweeps only inside run", async () => {
  await Effect.runPromise(
    Effect.gen(function* managedGrants() {
      const config = configFor(yield* directory);
      const [slot = "slot-one"] = config.accounts;
      const { backend } = yield* vaultFixture;
      yield* Effect.gen(function* runtimeWithGrants() {
        const sql = yield* SqlClient.SqlClient;
        yield* migrateGrantStore;
        let ready = true;
        let probes = 0;
        const scheduler = yield* TestClock.make();
        const start = Effect.gen(function* startWriter() {
          const recovered =
            yield* Deferred.make<Effect.Success<ReturnType<typeof recover>>>();
          const runtime = yield* startRuntime({
            ...config,
            owner: randomUUID(),
            probe: () =>
              Effect.sync(() => {
                probes += 1;
                return ready;
              }),
            recover: (token) =>
              recover(config, token).pipe(
                Effect.flatMap((state) => Deferred.succeed(recovered, state)),
                Effect.asVoid
              ),
          }).pipe(Effect.provideService(Clock.Clock, scheduler));
          return { runtime, state: yield* Deferred.await(recovered) };
        });
        // A previous writer left a drain and a started call, and stopped.
        const [older, drained, started] = yield* Effect.scoped(
          Effect.gen(function* previousWriter() {
            const previous = (yield* start).runtime.token.generation;
            const draining = yield* insertAttempt(
              config.pool,
              previous,
              slot,
              "draining",
              "future"
            );
            const calling = yield* insertAttempt(
              config.pool,
              previous,
              "slot-two",
              "started",
              "future"
            );
            return [previous, draining, calling] as const;
          })
        );

        const { runtime, state } = yield* start;
        const { generation } = runtime.token;
        assert.ok(generation > older);

        const stateOf = (id: string) =>
          sql<{ state: string; generation: string }>`SELECT state,
            generation::text AS generation FROM watch_grant_attempts
            WHERE attempt_id = ${id}`.pipe(Effect.map(([row]) => row));
        assert.deepEqual(yield* stateOf(drained), {
          state: "abandoned",
          generation: String(generation),
        });
        assert.deepEqual(yield* stateOf(started), {
          state: "uncertain",
          generation: String(generation),
        });
        const [mark] = yield* sql<{ generation: string }>`SELECT
          generation::text AS generation FROM watch_grant_feed
          WHERE pool = ${config.pool}`;
        assert.equal(Number(mark?.generation), generation);

        // A drain of this generation past its bound, whose waiter stopped.
        const expired = yield* insertAttempt(
          config.pool,
          generation,
          slot,
          "draining",
          "past"
        );
        // `activate` forks the sweep; its clock is this one.
        const clock = yield* TestClock.make();
        yield* state
          .activate(runtime)
          .pipe(Effect.provideService(Clock.Clock, clock));
        // Not ready: the sweep goes through `run`, which refuses it.
        ready = false;
        const before = probes;
        yield* clock.adjust(SWEEP_MS);
        yield* until(Effect.sync(() => probes > before));
        assert.equal((yield* stateOf(expired))?.state, "draining");
        ready = true;
        yield* clock.adjust(SWEEP_MS);
        yield* until(
          stateOf(expired).pipe(Effect.map((row) => row?.state === "abandoned"))
        );
        yield* runtime.drain;
      }).pipe(Effect.provide(backend));
    }).pipe(Effect.scoped, Effect.provide(postgres))
  );
});
