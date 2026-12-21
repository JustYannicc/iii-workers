import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Cause, Effect, Layer, Redacted } from "effect";
import { SqlClient, SqlError } from "effect/sql";
import { TestClock } from "effect/testing";
import {
  acquire,
  check,
  createLeaseTable,
} from "iii-effect-adapters/generation";
import { quarter } from "ledger/contracts";
import { test } from "vitest";

import { makeRouter } from "../src/routing/router.ts";
import { onRouteRetry, transaction } from "../src/routing/transaction.ts";
import { openOutbox } from "../src/team/outbox.ts";
import { route } from "./team-dispatch-fixture.ts";
import { postgres } from "./team-postgres.ts";
import { directory, start, usage } from "./team-usage-writer.ts";

const setup = Effect.gen(function* open() {
  const sql = yield* SqlClient.SqlClient;
  yield* createLeaseTable;
  yield* sql`CREATE SCHEMA fixture`;
  yield* sql`CREATE TABLE fixture.instant (millis bigint)`;
  yield* sql`INSERT INTO fixture.instant VALUES (${start - quarter})`;
  yield* sql`CREATE FUNCTION fixture.clock_timestamp() RETURNS timestamptz
    LANGUAGE sql AS 'SELECT to_timestamp(millis / 1000.0) FROM fixture.instant'`;
  yield* sql`SET search_path TO public, fixture, pg_catalog`;
  const token = yield* acquire("example", randomUUID(), 4 * quarter);
  const writer = yield* openOutbox(token);
  const at = (millis: number) =>
    Effect.andThen(
      sql`UPDATE fixture.instant SET millis=${millis}`,
      TestClock.setTime(millis)
    );
  yield* at(start);
  const router = makeRouter({
    pool: token.pool,
    generation: token.generation,
    key: Redacted.make(randomUUID()),
    check: check(token),
    maxAgeMs: 60_000,
    maxQueue: 1,
    maxWaitMs: 5000,
    pinMs: 300_000,
    inventory: Effect.succeed([
      {
        ...route,
        observedAt: start,
        windows: route.windows.map((window) => ({
          ...window,
          observedAt: start,
          resetAt: start + 60_000,
        })),
      },
    ]),
  });
  yield* router.initialize;
  yield* router.recover;
  const principal = {
    caller: randomUUID(),
    credential: randomUUID(),
    team: "blue",
    admin: false,
    maxConcurrent: 1,
    expiresAt: start + 60_000,
    entitlements: [],
  };
  const attempts = new Set<string>();
  const admit = router.admit(
    {
      principal,
      verify: Effect.succeed(principal),
      model: route.model,
      estimate: { requests: 1 },
    },
    (ticket) => {
      attempts.add(ticket.id);
      return writer.begin(
        ticket,
        principal.team,
        principal.caller,
        0,
        directory
      );
    }
  );
  return { sql, writer, router, at, attempts, admit, principal };
});

const run = async <E>(program: Effect.Effect<void, E, SqlClient.SqlClient>) => {
  await Effect.runPromise(
    program.pipe(Effect.provide(Layer.merge(postgres, TestClock.layer())))
  );
};

test.each(["update", "commit"])(
  "serialization failure at %s leaves only the committed ticket",
  async (stage) => {
    await run(
      Effect.gen(function* retry() {
        const { sql, writer, router, at, attempts, admit, principal } =
          yield* setup;
        // A sequence survives rollback. Fail twice, after the outbox insert.
        yield* sql`CREATE SEQUENCE tries`;
        yield* sql`CREATE FUNCTION collide() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN
            IF nextval('tries') <= 2 THEN
              RAISE EXCEPTION 'retry' USING ERRCODE='40001';
            END IF;
            RETURN NEW;
          END $$`;
        yield* stage === "update"
          ? sql`CREATE TRIGGER collide AFTER UPDATE ON gateway_route_state
              FOR EACH ROW EXECUTE FUNCTION collide()`
          : sql`CREATE CONSTRAINT TRIGGER collide AFTER INSERT ON gateway_outbox
              DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION collide()`;
        const ticket = yield* admit;
        assert.equal(attempts.size, 3);
        assert.deepEqual(yield* sql`SELECT delivery FROM gateway_outbox`, [
          { delivery: ticket.id },
        ]);
        yield* router.finish(
          ticket,
          { kind: "completed", actual: { requests: 1 } },
          writer.finish(ticket.id, "ok", usage, "terminal", principal.caller)
        );
        assert.equal(yield* writer.flush, 1);
        yield* at(start + quarter);
        assert.equal(yield* writer.certify, true);
        assert.deepEqual(yield* sql`SELECT delivery FROM ledger_attempts`, [
          { delivery: ticket.id },
        ]);
        assert.deepEqual(
          yield* sql`SELECT bucket::float8, certificate->'poolSafe' AS safe FROM ledger_intervals`,
          [{ bucket: start, safe: false }]
        );
      })
    );
  }
);

test("exhausting retries leaves the last reservation pending across a new admission", async () => {
  await run(
    Effect.gen(function* exhausted() {
      const { sql, writer, router, at, attempts, admit } = yield* setup;
      yield* sql`CREATE FUNCTION abort_route() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'retry' USING ERRCODE='40001'; END $$`;
      yield* sql`CREATE TRIGGER abort_route AFTER UPDATE ON gateway_route_state
        FOR EACH ROW EXECUTE FUNCTION abort_route()`;
      assert.equal((yield* Effect.flip(admit)).reason, "unavailable");
      assert.equal(attempts.size, 4);
      yield* sql`DROP TRIGGER abort_route ON gateway_route_state`;
      const ticket = yield* admit;
      yield* router.finish(
        ticket,
        { kind: "interrupted" },
        writer.finish(ticket.id, "interrupted")
      );
      assert.equal(yield* writer.flush, 1);
      yield* at(start + quarter);
      assert.equal(yield* writer.certify, false);
      yield* at(start + quarter + 101);
      assert.equal(yield* writer.certify, true);
      assert.deepEqual(yield* sql`SELECT bucket FROM ledger_intervals`, []);
    })
  );
});

const owner = { pool: "example", generation: 1 };
const conflict = new SqlError.SqlError({
  reason: new SqlError.SerializationError({ cause: "retry" }),
});
const dropped = new SqlError.SqlError({
  reason: new SqlError.ConnectionError({ cause: "lost" }),
});

test("mixed failures, connection loss and a failed lease recheck never release", async () => {
  await run(
    Effect.gen(function* uncertain() {
      for (const [failure, expected] of [
        [Cause.fail(dropped), 1],
        [Cause.fail({ reason: conflict.reason }), 1],
        [Cause.combine(Cause.fail(conflict), Cause.fail(dropped)), 1],
        [Cause.fail(conflict), 2],
      ] as const) {
        let checks = 0;
        let releases = 0;
        const checkLease = Effect.suspend(() => {
          checks += 1;
          return checks === 1 ? Effect.void : Effect.fail("lease lost");
        });
        const work = Effect.gen(function* reserve() {
          const register = yield* onRouteRetry(owner);
          assert.ok(register);
          register(() => {
            releases += 1;
          });
          return yield* Effect.failCause(failure);
        });
        yield* Effect.flip(transaction({ ...owner, check: checkLease }, work));
        assert.equal(checks, expected);
        assert.equal(releases, 0);
      }
    })
  );
});

test("a routing retry belongs only to its outer transaction, pool and generation", async () => {
  await run(
    Effect.gen(function* scope() {
      const sql = yield* SqlClient.SqlClient;
      const options = { ...owner, check: Effect.void };
      assert.equal(yield* onRouteRetry(owner), undefined);
      yield* transaction(
        options,
        Effect.gen(function* registration() {
          assert.ok(yield* onRouteRetry(owner));
          assert.equal(
            yield* onRouteRetry({ ...owner, pool: "other" }),
            undefined
          );
          assert.equal(
            yield* onRouteRetry({ ...owner, generation: 2 }),
            undefined
          );
          const other = Effect.gen(function* separateClient() {
            const client = yield* SqlClient.SqlClient;
            return yield* client.withTransaction(onRouteRetry(owner));
          });
          assert.equal(
            yield* other.pipe(Effect.provide(Layer.fresh(postgres))),
            undefined
          );
        })
      );
      assert.equal(
        yield* sql.withTransaction(transaction(options, onRouteRetry(owner))),
        undefined
      );
    })
  );
});
