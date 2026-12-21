import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";

import { Deferred, Effect, Fiber, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { initializeAdminAudit, recordAdminAudit } from "events/admin";
import { testLayer } from "iii-effect";
import {
  acquire,
  check,
  createLeaseTable,
  fenced,
  renew,
  withConfirmation,
} from "iii-effect-adapters/generation";
import { quarter } from "ledger/contracts";
import { afterEach, test, vi } from "vitest";
import { migrateGrantStore } from "watch/grants";

import { deliverOne } from "../src/team/audit-delivery.ts";
import { wireGrants } from "../src/team/grant-wiring.ts";
import { openOutbox } from "../src/team/outbox.ts";
import { postgres } from "./team-postgres.ts";
import { directory as evidence, start, usage } from "./team-usage-writer.ts";
import { directory as privateDirectory } from "./team-vault-fixture.ts";

const take = (pool: string) => acquire(pool, randomUUID(), 60_000);
const ticket = () => ({
  id: randomUUID(),
  provider: "lab",
  model: "tiny",
  peakStreams: 1,
});

afterEach(() => {
  vi.unstubAllEnvs();
});

test("a suspended generation stops outbox setup before its first business statement", async () => {
  await Effect.runPromise(
    Effect.gen(function* suspended() {
      const sql = yield* SqlClient.SqlClient;
      yield* createLeaseTable;
      const token = yield* acquire(randomUUID(), randomUUID(), 4 * 86_400_000);
      const stopped = withConfirmation(token, {
        fresh: () => false,
        wait: Effect.succeed(false),
        fault: Effect.void,
      });

      assert.equal(yield* Effect.isFailure(openOutbox(stopped)), true);
      const [row] = yield* sql<{ started: boolean }>`SELECT
        pg_catalog.to_regclass('ledger_rates') IS NOT NULL AS started`;
      assert.equal(row?.started, false);
    }).pipe(Effect.provide(postgres))
  );
});

test("usage maintenance and sealing pause at their transaction fence and resume after renewal", async () => {
  vi.stubEnv("LEDGER_ZONE", "UTC");
  await Effect.runPromise(
    Effect.gen(function* maintenance() {
      const sql = yield* SqlClient.SqlClient;
      yield* createLeaseTable;
      yield* sql`CREATE SCHEMA fixture`;
      yield* sql`CREATE TABLE fixture.instant (millis bigint)`;
      yield* sql`INSERT INTO fixture.instant VALUES (${start - quarter})`;
      yield* sql`CREATE FUNCTION fixture.clock_timestamp() RETURNS timestamptz
        LANGUAGE sql AS 'SELECT to_timestamp(millis / 1000.0) FROM fixture.instant'`;
      yield* sql`SET search_path TO public, fixture, pg_catalog`;
      const at = (millis: number) =>
        sql`UPDATE fixture.instant SET millis=${millis}`.pipe(
          Effect.andThen(TestClock.setTime(millis))
        );
      yield* TestClock.setTime(start - quarter);
      const token = yield* acquire(randomUUID(), randomUUID(), 4 * 86_400_000);
      let fresh = true;
      const confirmed = withConfirmation(token, {
        fresh: () => fresh,
        wait: Effect.suspend(() => Effect.succeed(fresh)),
        fault: Effect.void,
      });
      const outbox = yield* openOutbox(confirmed);

      const request = ticket();
      yield* at(start + 1000);
      yield* sql.withTransaction(
        outbox.begin(request, "blue", request.id, 0, evidence)
      );
      yield* sql.withTransaction(
        outbox.finish(request.id, "ok", usage, "terminal", request.id)
      );
      yield* at(start + quarter);
      fresh = false;
      assert.equal(yield* Effect.isFailure(outbox.flush), true);
      assert.equal(yield* Effect.isFailure(outbox.certify), true);
      assert.deepEqual(
        yield* sql`SELECT delivery FROM gateway_outbox WHERE delivery=${request.id}`,
        [{ delivery: request.id }]
      );
      assert.deepEqual(yield* sql`SELECT bucket FROM ledger_intervals`, []);

      fresh = true;
      yield* renew(token, 60_000);
      assert.equal(yield* outbox.flush, 1);
      assert.equal(yield* outbox.certify, true);
      assert.deepEqual(
        yield* sql`SELECT bucket::float8 FROM ledger_intervals`,
        [{ bucket: start }]
      );
    }).pipe(Effect.provide(Layer.merge(postgres, TestClock.layer())))
  );
});

test("an already fenced transaction can finish, while the next one waits for the same token", async () => {
  await Effect.runPromise(
    Effect.gen(function* transactions() {
      const sql = yield* SqlClient.SqlClient;
      yield* createLeaseTable;
      const token = yield* take(randomUUID());
      yield* sql`CREATE TABLE pause_site_writes (value integer PRIMARY KEY)`;
      let fresh = true;
      const confirmed = withConfirmation(token, {
        fresh: () => fresh,
        wait: Effect.suspend(() => Effect.succeed(fresh)),
        fault: Effect.void,
      });

      yield* fenced(
        confirmed,
        Effect.sync(() => {
          fresh = false;
        }).pipe(Effect.andThen(sql`INSERT INTO pause_site_writes VALUES (1)`))
      );
      assert.deepEqual(yield* sql`SELECT value FROM pause_site_writes`, [
        { value: 1 },
      ]);
      assert.equal(
        yield* Effect.isFailure(
          fenced(confirmed, sql`INSERT INTO pause_site_writes VALUES (2)`)
        ),
        true
      );
      fresh = true;
      yield* renew(token, 60_000);
      yield* fenced(confirmed, sql`INSERT INTO pause_site_writes VALUES (2)`);
      assert.deepEqual(
        yield* sql`SELECT value FROM pause_site_writes ORDER BY value`,
        [{ value: 1 }, { value: 2 }]
      );
    }).pipe(Effect.provide(postgres))
  );
});

test("a pending confirmation keeps the first fence closed until its permit is released", async () => {
  await Effect.runPromise(
    Effect.gen(function* waitOutsideTransaction() {
      const sql = yield* SqlClient.SqlClient;
      yield* createLeaseTable;
      const token = yield* take(randomUUID());
      yield* sql`CREATE TABLE pause_pending_writes (value integer PRIMARY KEY)`;
      const entered = Deferred.makeUnsafe<undefined>();
      const permit = Deferred.makeUnsafe<boolean>();
      let fresh = false;
      let body = 0;
      const confirmed = withConfirmation(token, {
        fresh: () => fresh,
        wait: Deferred.succeed(entered, undefined).pipe(
          Effect.andThen(Deferred.await(permit))
        ),
        fault: Effect.void,
      });
      const pending = yield* Effect.forkChild(
        fenced(
          confirmed,
          Effect.sync(() => {
            body += 1;
          }).pipe(
            Effect.andThen(sql`INSERT INTO pause_pending_writes VALUES (1)`)
          )
        ),
        { startImmediately: true }
      );
      yield* Deferred.await(entered);
      assert.equal(body, 0);
      fresh = true;
      yield* Deferred.succeed(permit, true);
      yield* Fiber.join(pending);
      assert.equal(body, 1);
      assert.deepEqual(yield* sql`SELECT value FROM pause_pending_writes`, [
        { value: 1 },
      ]);
    }).pipe(Effect.provide(postgres))
  );
});

test("grant migration does not cross its fence while this generation is suspended", async () => {
  await Effect.runPromise(
    Effect.gen(function* grants() {
      const sql = yield* SqlClient.SqlClient;
      yield* createLeaseTable;
      yield* migrateGrantStore;
      yield* sql`DROP TABLE watch_grant_feed`;
      const token = yield* take(randomUUID());
      const stopped = withConfirmation(token, {
        fresh: () => false,
        wait: Effect.succeed(false),
        fault: Effect.void,
      });

      assert.equal(
        yield* Effect.isFailure(
          wireGrants(stopped, { accounts: ["slot-a"], drainMs: 1000 })
        ),
        true
      );
      const [row] = yield* sql<{ present: boolean }>`SELECT
        pg_catalog.to_regclass('watch_grant_feed') IS NOT NULL AS present`;
      assert.equal(row?.present, false);
    }).pipe(Effect.provide(postgres))
  );
});

test("audit delivery does not claim or send a receipt while freshness is lost", async () => {
  const sent: string[] = [];
  const decode = Schema.decodeUnknownSync(
    Schema.Struct({ message: Schema.String })
  );
  const engine = testLayer({
    intercept: ({ functionId, payload }, proceed) => {
      if (functionId === "engine::log::info") {
        sent.push(decode(payload).message);
        return Effect.succeed(null);
      }
      return proceed;
    },
  });
  await Effect.runPromise(
    Effect.gen(function* audit() {
      const sql = yield* SqlClient.SqlClient;
      const key = `${yield* privateDirectory}/admin-key`;
      writeFileSync(key, randomBytes(32).toString("hex"), { mode: 0o600 });
      vi.stubEnv("EVENTS_ADMIN_KEY_FILE", key);
      yield* createLeaseTable;
      yield* initializeAdminAudit;
      const token = yield* take(randomUUID());
      yield* recordAdminAudit({
        operation: "key.revoke",
        outcome: "applied",
      });
      const pending = sql<{
        attempts: number;
      }>`SELECT attempts FROM events_admin_outbox`;
      assert.deepEqual(yield* pending, [{ attempts: 0 }]);
      let fresh = false;
      const current = withConfirmation(token, {
        fresh: () => fresh,
        wait: Effect.suspend(() => Effect.succeed(fresh)),
        fault: Effect.void,
      });
      const owner = { token: current, fresh: () => fresh };
      assert.equal(
        yield* Effect.isFailure(deliverOne(owner).pipe(Effect.provide(engine))),
        true
      );
      assert.deepEqual(yield* pending, [{ attempts: 0 }]);
      assert.deepEqual(sent, []);

      fresh = true;
      yield* renew(token, 60_000);
      let checks = 0;
      const staleAfterWait = {
        token: current,
        fresh: () => {
          checks += 1;
          return checks === 1;
        },
      };
      assert.equal(
        yield* Effect.isFailure(
          deliverOne(staleAfterWait).pipe(Effect.provide(engine))
        ),
        true
      );
      assert.equal(checks, 2);
      assert.deepEqual(yield* pending, [{ attempts: 0 }]);
      assert.deepEqual(sent, []);

      assert.equal(yield* deliverOne(owner).pipe(Effect.provide(engine)), 0);
      assert.equal(sent.length, 1);
      assert.deepEqual(yield* pending, [{ attempts: 1 }]);
    }).pipe(Effect.scoped, Effect.provide(postgres))
  );
});

test("a standalone check that crosses suspension waits outside the lease lock", async () => {
  await Effect.runPromise(
    Effect.gen(function* delayedRead() {
      yield* createLeaseTable;
      const token = yield* take(randomUUID());
      const sql = yield* SqlClient.SqlClient;
      const waiting = yield* Deferred.make<undefined>();
      const renewed = yield* Deferred.make<boolean>();
      let fresh = true;
      const guarded = withConfirmation(token, {
        fresh: () => fresh,
        wait: Deferred.succeed(waiting, undefined).pipe(
          Effect.andThen(Deferred.await(renewed))
        ),
        fault: Effect.die("a delayed positive answer is not lease loss"),
      });
      const busy = yield* Deferred.make<undefined>();
      const session = yield* Effect.forkChild(
        sql.reserve.pipe(
          Effect.andThen(Deferred.succeed(busy, undefined)),
          Effect.andThen(Effect.never),
          Effect.scoped
        )
      );
      yield* Deferred.await(busy);
      const reading = yield* Effect.forkChild(check(guarded), {
        startImmediately: true,
      });
      fresh = false;
      yield* Fiber.interrupt(session);
      yield* Deferred.await(waiting);
      assert.equal(reading.pollUnsafe(), undefined);
      yield* renew(token, 60_000);
      fresh = true;
      yield* Deferred.succeed(renewed, true);
      yield* Fiber.join(reading);
    }).pipe(Effect.provide(postgres))
  );
});
