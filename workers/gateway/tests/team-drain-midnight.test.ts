import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Deferred, Effect, Fiber, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { fenced } from "iii-effect-adapters/generation";
import { startRuntime } from "iii-effect-adapters/pool-runtime";
import { quarter } from "ledger/contracts";
import { day } from "ledger/ingest";
import { performance } from "ledger/queries";
import { afterEach, test, vi } from "vitest";

import { usageMaintenance } from "../src/team/managed-recovery.ts";
import { openOutbox } from "../src/team/outbox.ts";
import { postgres } from "./team-postgres.ts";
import { directory, end, start, usage } from "./team-usage-writer.ts";

afterEach(() => {
  vi.unstubAllEnvs();
});

const midnight = (mode: "idle" | "active" | "live", ahead = 0) =>
  Effect.gen(function* crossMidnight() {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE SCHEMA fixture`;
    yield* sql`CREATE TABLE fixture.instant (millis bigint)`;
    yield* sql`INSERT INTO fixture.instant VALUES (${start - 1})`;
    yield* sql`CREATE FUNCTION fixture.clock_timestamp() RETURNS timestamptz
      LANGUAGE sql AS 'SELECT to_timestamp(millis / 1000.0) FROM fixture.instant'`;
    yield* sql`SET search_path TO public, fixture, pg_catalog`;
    const at = (time: number) =>
      sql`UPDATE fixture.instant SET millis=${time}`.pipe(
        Effect.andThen(TestClock.setTime(time))
      );
    yield* at(start - 1);
    const ready =
      yield* Deferred.make<Effect.Success<ReturnType<typeof openOutbox>>>();
    const runtime = yield* startRuntime({
      pool: "example",
      owner: randomUUID(),
      ttlMs: 4 * day,
      renewMs: day,
      drainMs: 5000,
      probe: () => Effect.succeed(true),
      recover: (token) =>
        openOutbox(token).pipe(
          Effect.flatMap((writer) => Deferred.succeed(ready, writer)),
          Effect.asVoid
        ),
      beforeRelease: Deferred.await(ready).pipe(
        Effect.flatMap((writer) => usageMaintenance(writer).drain),
        Effect.provideService(SqlClient.SqlClient, sql)
      ),
    });
    const writer = yield* Deferred.await(ready);
    yield* at(end - quarter + 1000);
    for (let i = 0; i < 95; i += 1) {
      assert.equal(yield* writer.certify, true);
    }
    for (let i = 0; i < 3; i += 1) {
      const id = randomUUID();
      const ticket = { id, provider: "lab", model: "tiny", peakStreams: 1 };
      yield* fenced(
        runtime.token,
        writer.begin(ticket, "blue", id, 0, directory)
      );
      yield* fenced(
        runtime.token,
        writer.finish(id, "ok", usage, "terminal", id)
      );
    }
    assert.equal(yield* writer.flush, 3);
    yield* at(end - 100);
    yield* TestClock.setTime(end - 100 + ahead);
    if (mode === "live") {
      yield* at(end + 100);
      assert.equal(yield* writer.certify, true);
    } else {
      const entered = yield* Deferred.make<undefined>();
      const done = yield* Deferred.make<undefined>();
      if (mode === "active") {
        yield* Effect.forkChild(
          runtime.run(
            Deferred.succeed(entered, undefined).pipe(
              Effect.andThen(Deferred.await(done))
            )
          )
        );
        yield* Deferred.await(entered);
      }
      yield* writer.beginDrain;
      const drain = yield* Effect.forkChild(runtime.drain, {
        startImmediately: true,
      });
      if (mode === "active") {
        yield* at(end + 100);
        // A regular tick while the last call runs has the same cutoff.
        const advanced = yield* writer.certify;
        yield* Deferred.succeed(done, undefined);
        assert.equal(advanced, false);
      }
      yield* Fiber.join(drain);
      yield* at(end + 100);
    }
    const seals =
      yield* sql`SELECT bucket::float8 FROM ledger_intervals ORDER BY bucket`;
    const report = yield* performance(() =>
      Effect.succeed({ since: start - day, intervals: [] })
    );
    return { seals, state: report.current.state };
  }).pipe(
    Effect.scoped,
    Effect.provide(Layer.merge(postgres, TestClock.layer()))
  );

test("one tracked call crossing midnight cannot add the last seal during a drain", async () => {
  vi.stubEnv("LEDGER_ZONE", "UTC");
  const idle = await Effect.runPromise(midnight("idle"));
  assert.equal(idle.seals.length, 95);
  assert.equal(idle.state, "missing");
  assert.deepEqual(await Effect.runPromise(midnight("active")), idle);
});

test("the drain cutoff covers a database clock still just before midnight", async () => {
  vi.stubEnv("LEDGER_ZONE", "UTC");
  const idle = await Effect.runPromise(midnight("idle", 150));
  assert.equal(idle.seals.length, 95);
  assert.equal(idle.state, "missing");
  assert.deepEqual(await Effect.runPromise(midnight("active", 150)), idle);
});

test("without a drain the live writer still seals midnight and completes the day", async () => {
  vi.stubEnv("LEDGER_ZONE", "UTC");
  const live = await Effect.runPromise(midnight("live"));
  assert.equal(live.seals.length, 96);
  assert.equal(live.state, "complete");
});
