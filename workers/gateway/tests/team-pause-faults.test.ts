import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { waitFor } from "iii-effect";
import { startRuntime } from "iii-effect-adapters/pool-runtime";
import { test } from "vitest";

import { start } from "./team-pause-fixture.ts";
import { postgres } from "./team-postgres.ts";

test.each([
  [0, "40001", "renewal_unconfirmed"],
  [10_000, "40001", "suspension"],
  [0, "42501", "writer_defect"],
  [10_000, "42501", "writer_defect"],
] as const)(
  "renewal with tolerance %i and SQLSTATE %s results in %s",
  async (pauseMs, code, reason) => {
    await Effect.runPromise(
      Effect.gen(function* failure() {
        const sql = yield* SqlClient.SqlClient;
        const { scheduler, runtime, faults, confirmations } =
          yield* start(pauseMs);
        yield* sql`CREATE FUNCTION fail_renewal() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'renewal refused' USING ERRCODE = TG_ARGV[0]; END $$`;
        yield* code === "40001"
          ? sql`CREATE TRIGGER fail BEFORE UPDATE ON pool_leases FOR EACH ROW EXECUTE FUNCTION fail_renewal('40001')`
          : sql`CREATE TRIGGER fail BEFORE UPDATE ON pool_leases FOR EACH ROW EXECUTE FUNCTION fail_renewal('42501')`;
        yield* scheduler.adjust(5000);
        if (reason === "suspension") {
          yield* waitFor(
            "failed renewal suspended the writer",
            () => !runtime.fresh()
          );
          assert.equal(runtime.isStopped(), false);
          assert.deepEqual(faults, []);
          yield* sql`DROP TRIGGER fail ON pool_leases`;
          yield* scheduler.adjust(250);
          yield* waitFor("new heartbeat confirmed", runtime.fresh);
          assert.deepEqual(faults, []);
          return;
        }
        yield* runtime.stopped;
        yield* runtime.fault;
        assert.deepEqual(faults, [reason]);
        assert.deepEqual(confirmations, [25_000, -1]);
      }).pipe(Effect.scoped, Effect.provide(postgres))
    );
  }
);

test("an invalid lease configuration reports a permanent defect before acquisition", async () => {
  const faults: string[] = [];
  await Effect.runPromise(
    startRuntime({
      pool: randomUUID(),
      owner: randomUUID(),
      ttlMs: 30_000,
      renewMs: 5000,
      drainMs: 1000,
      pauseMs: 1,
      recover: () => Effect.die("unexpected recovery"),
      probe: () => Effect.succeed(true),
      onLeaseFault: (reason) => {
        faults.push(reason);
      },
    }).pipe(Effect.flip, Effect.scoped, Effect.provide(postgres))
  );
  assert.deepEqual(faults, ["writer_defect"]);
});

test("a planned shutdown or an unresolved write does not invent a lease cause", async () => {
  await Effect.runPromise(
    Effect.gen(function* stopping() {
      const planned = yield* start();
      yield* planned.runtime.drain;
      assert.deepEqual(planned.faults, []);
      assert.deepEqual(planned.confirmations, [25_000]);
      const failed = yield* start();
      yield* failed.runtime.fault;
      yield* failed.runtime.fault;
      assert.deepEqual(failed.faults, []);
      assert.deepEqual(failed.confirmations, [25_000, -1]);
    }).pipe(Effect.scoped, Effect.provide(postgres))
  );
});
