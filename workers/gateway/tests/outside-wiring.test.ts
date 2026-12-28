import assert from "node:assert/strict";
import { setTimeout } from "node:timers/promises";

import { Effect, Fiber } from "effect";
import type { Duration } from "effect";
import { SqlClient } from "effect/sql";
import { test } from "vitest";

import type { TeamConfig } from "../src/team/config.ts";
import { WriterSignals } from "../src/team/writer-signals.ts";
import type { WriterRecorder } from "../src/team/writer-signals.ts";
import { owner } from "./team-managed-owner.ts";
import { postgres } from "./team-postgres.ts";
import { proxySocket } from "./team-takeover.ts";
import { configFor, directory, vaultFixture } from "./team-vault-fixture.ts";
import { collectSignals } from "./writer-signals.ts";

const startWith = (changes: Partial<TeamConfig>) =>
  Effect.gen(function* start() {
    const told: Parameters<NonNullable<WriterRecorder["outside"]>>[0][] = [];
    const recorder: WriterRecorder = {
      ...collectSignals().signals,
      outside: (what) => {
        told.push(what);
      },
    };
    const config = { ...configFor(yield* directory), ...changes };
    const proxy = yield* proxySocket(config);
    const vault = yield* vaultFixture;
    const writer = yield* owner(config, vault, 1).pipe(
      Effect.provideService(WriterSignals, recorder)
    );
    const { status, elapsed } = writer;
    const probe = Effect.promise(async () => await status.probe());
    // A line that comes back needs a new proof. Its next look is a second away.
    const comeBack = Effect.gen(function* comeBack() {
      vault.route.up = false;
      assert.equal(yield* probe, "starting");
      assert.equal(told.at(-1), "office_route");
      vault.route.up = true;
      yield* elapsed.adjust("3 seconds");
    });
    return { ...writer, told, proxy, vault, probe, comeBack };
  });
const started = startWith({});

test("a running writer reports what its route check found, and a slow page only when all else passed", async () => {
  await Effect.runPromise(
    Effect.gen(function* exercise() {
      const {
        told,
        vault,
        status,
        elapsed,
        scheduler,
        pauseAccess,
        probe,
        comeBack,
      } = yield* started;
      yield* comeBack;
      yield* scheduler.adjust("1 second");
      assert.equal(yield* probe, undefined);
      assert.equal(told.at(-1), undefined);
      yield* comeBack;
      vault.route.fetching = elapsed.adjust("1200 millis");
      const late = status.probe();
      yield* scheduler.adjust("1 second");
      assert.equal(yield* Effect.promise(async () => await late), undefined);
      assert.equal(told.at(-1), "address_check");
      // The page is still slow. Now Access does not answer either.
      yield* comeBack;
      const access = pauseAccess();
      const answer = status.probe();
      yield* scheduler.adjust("1 second");
      yield* Effect.promise(async () => await access);
      assert.equal(
        yield* Effect.promise(async () => await answer),
        "access_unavailable"
      );
      assert.equal(told.at(-1), undefined);
    }).pipe(Effect.scoped, Effect.provide(postgres))
  );
});

test("a running writer at the store's limit is ready for 25 hours and then names the store", async () => {
  await Effect.runPromise(
    Effect.gen(function* exercise() {
      const { told, proxy, vault, elapsed, scheduler, probe } = yield* started;
      const later = (by: Duration.Input) =>
        Effect.andThen(elapsed.adjust(by), scheduler.adjust("1 second"));
      // A check's answer is reused for half a second. The proxy has to have read
      // its record before the limit, or it has none to name.
      proxy.readRecords();
      vault.calls.length = 0;
      yield* later("1 second");
      assert.equal(yield* probe, undefined);
      assert.ok(vault.calls.includes("secrets::resolve"));
      // After such a jump the writer first has to renew its lease.
      const settled = scheduler.adjust("15 seconds").pipe(
        Effect.andThen(probe),
        Effect.andThen(
          probe.pipe(
            Effect.repeat({
              until: (reason) => reason === undefined,
              times: 200,
            })
          )
        )
      );
      vault.limit(true);
      yield* later("61 minutes");
      yield* probe;
      yield* later("15 seconds");
      assert.equal(yield* settled, undefined);
      assert.equal(told.at(-1), undefined);
      yield* later("24 hours");
      yield* probe;
      yield* later("15 seconds");
      assert.equal(yield* settled, "starting");
      assert.equal(told.at(-1), "secret_store");
      vault.limit(false);
      yield* later("5 minutes");
      assert.equal(yield* settled, undefined);
      assert.equal(told.at(-1), undefined);
    }).pipe(Effect.scoped, Effect.provide(postgres))
  );
});

// What PostgreSQL then says to each regular pass over the usage records.
const refuseUsage = Effect.gen(function* refuseDeletes() {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE FUNCTION refuse() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE insufficient_privilege; END $$`;
  yield* sql`CREATE TRIGGER refuse BEFORE DELETE ON gateway_outbox
    FOR EACH STATEMENT EXECUTE FUNCTION refuse()`;
});

// A writer that also survives a pause of its database, with looks five seconds apart.
const patient = Effect.gen(function* startPatient() {
  const writer = yield* startWith({
    ttlMs: 30_000,
    renewMs: 5000,
    pauseMs: 10_000,
  });
  const { elapsed, scheduler, probe } = writer;
  // Five seconds on, in which the writer renews its lease. Whatever a look
  // then waits for, also a heartbeat that has to be tried again, gets the
  // time it needs. Nothing here may wait for a clock that stands still.
  const look = Effect.gen(function* lookLater() {
    yield* elapsed.adjust("5 seconds");
    yield* scheduler.adjust("5 seconds");
    const looking = yield* Effect.forkChild(probe, {
      startImmediately: true,
    });
    while (looking.pollUnsafe() === undefined) {
      yield* Effect.promise(async () => {
        await setTimeout(5);
      });
      yield* scheduler.adjust("50 millis");
    }
    return yield* Fiber.join(looking);
  });
  const until = (reason: string | undefined) =>
    look.pipe(
      Effect.repeat({ until: (found) => found === reason, times: 20 }),
      Effect.tap((found) =>
        Effect.sync(() => {
          assert.equal(found, reason);
        })
      )
    );
  return { ...writer, look, until };
});

test("a running writer at the store's limit names it as soon as no access is left", async () => {
  await Effect.runPromise(
    Effect.gen(function* exercise() {
      const { told, proxy, vault, look, until } = yield* patient;
      proxy.readRecords();
      // Past its start.
      yield* Effect.repeat(look, { times: 121 });
      yield* until(undefined);
      // Their renewals are on their way, and the store is well.
      proxy.endAccess(true);
      yield* Effect.repeat(look, { times: 3 });
      yield* until(undefined);
      proxy.endAccess(false);
      vault.limit(true);
      yield* Effect.repeat(look, { times: 5 });
      yield* until(undefined);
      assert.ok(!told.includes("secret_store"));
      proxy.endAccess(true);
      yield* until("starting");
      assert.equal(told.at(-1), "secret_store");
      proxy.endAccess(false);
      yield* until(undefined);
      assert.equal(told.at(-1), undefined);
    }).pipe(Effect.scoped, Effect.provide(postgres))
  );
});

test("a running writer names the store only while nothing of the pool's own is wrong", async () => {
  await Effect.runPromise(
    Effect.gen(function* exercise() {
      const {
        told,
        proxy,
        vault,
        status,
        elapsed,
        scheduler,
        probe,
        comeBack,
      } = yield* started;
      // Later, and after the route's next look, which is a second away.
      const later = (by: Duration.Input) =>
        Effect.andThen(elapsed.adjust(by), scheduler.adjust("1 second"));
      // The store turns the pool down, and later takes it back.
      yield* later(0);
      proxy.readRecords();
      assert.equal(yield* probe, undefined);
      vault.limit(true, "permission_denied");
      yield* later("61 minutes");
      yield* probe;
      yield* later("15 seconds");
      assert.equal(yield* probe, "starting");
      assert.equal(told.at(-1), "secret_store");
      // Neither is a wrong address the store's, nor a route daemon that ended.
      yield* comeBack;
      vault.route.seen = "192.0.2.2";
      yield* scheduler.adjust("1 second");
      assert.equal(yield* probe, "starting");
      assert.equal(told.at(-1), undefined);
      vault.route.seen = "192.0.2.1";
      yield* comeBack;
      yield* scheduler.adjust("1 second");
      assert.equal(yield* probe, "starting");
      assert.equal(told.at(-1), "secret_store");
      vault.route.daemon = false;
      vault.route.up = false;
      assert.equal(yield* probe, "starting");
      assert.equal(told.at(-1), undefined);
      vault.route.daemon = true;
      yield* comeBack;
      yield* scheduler.adjust("1 second");
      assert.equal(yield* probe, "starting");
      assert.equal(told.at(-1), "secret_store");
      // The grant store is read before the vault, and one that appears while the
      // pool runs is a fault.
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE watch_grant_feed(pool text)`;
      assert.equal(yield* probe, "starting");
      assert.equal(told.at(-1), undefined);
      yield* sql`DROP TABLE watch_grant_feed`;
      assert.equal(yield* probe, "starting");
      assert.equal(told.at(-1), "secret_store");
      // A proxy that hangs is no fault of the store's.
      const stalled = proxy.stall();
      const cut = status.probe();
      yield* Effect.promise(async () => {
        await stalled;
      });
      yield* scheduler.adjust("4500 millis");
      assert.equal(yield* Effect.promise(async () => await cut), "starting");
      assert.equal(told.at(-1), undefined);
      proxy.resumeReady();
      vault.limit(false);
      yield* later("5 minutes");
      // After such a jump the writer first has to renew its lease.
      yield* scheduler.adjust("15 seconds");
      yield* probe.pipe(
        Effect.repeat({ until: (reason) => reason === undefined, times: 200 })
      );
      assert.equal(yield* probe, undefined);
      assert.equal(told.at(-1), undefined);
    }).pipe(Effect.scoped, Effect.provide(postgres))
  );
});

test("a running writer names what is wrong with its usage records and serves again after the repair", async () => {
  await Effect.runPromise(
    Effect.gen(function* exercise() {
      const { told, vault, elapsed, scheduler, probe } = yield* started;
      const sql = yield* SqlClient.SqlClient;
      yield* scheduler.adjust("1 second");
      assert.equal(yield* probe, undefined);
      yield* refuseUsage;
      const settle = (wanted: string | undefined) =>
        scheduler
          .adjust("5 seconds")
          .pipe(
            Effect.andThen(probe),
            Effect.repeat({ until: (reason) => reason === wanted, times: 50 })
          );
      assert.equal(yield* settle("ledger_unavailable"), "ledger_unavailable");
      assert.equal(told.at(-1), "usage_database");
      // The records are looked at first, so a line that goes too changes nothing.
      vault.route.up = false;
      assert.equal(yield* probe, "ledger_unavailable");
      assert.equal(told.at(-1), "usage_database");
      vault.route.up = true;
      yield* elapsed.adjust("3 seconds");
      yield* sql`DROP TRIGGER refuse ON gateway_outbox`;
      assert.equal(yield* settle(undefined), undefined);
      assert.equal(told.at(-1), undefined);
    }).pipe(Effect.scoped, Effect.provide(postgres))
  );
});

test("a writer whose records are repaired names the store next if no access is left, and then serves", async () => {
  await Effect.runPromise(
    Effect.gen(function* exercise() {
      const { told, proxy, vault, look, until } = yield* patient;
      const sql = yield* SqlClient.SqlClient;
      proxy.readRecords();
      // Past its start.
      yield* Effect.repeat(look, { times: 121 });
      yield* until(undefined);
      told.length = 0;
      yield* refuseUsage;
      yield* until("ledger_unavailable");
      assert.equal(told.at(-1), "usage_database");
      // Meanwhile the store takes no renewals, and every access ends.
      vault.limit(true);
      proxy.endAccess(true);
      yield* Effect.repeat(look, { times: 5 });
      assert.equal(told.at(-1), "usage_database");
      yield* sql`DROP TRIGGER refuse ON gateway_outbox`;
      yield* until("starting");
      assert.equal(told.at(-1), "secret_store");
      proxy.endAccess(false);
      yield* until(undefined);
      assert.equal(told.at(-1), undefined);
      // One after the other, and neither comes back.
      const words = told.filter((word, at) => word !== told[at - 1]);
      assert.deepEqual(words, [
        "usage_database",
        undefined,
        "secret_store",
        undefined,
      ]);
    }).pipe(Effect.scoped, Effect.provide(postgres))
  );
});
