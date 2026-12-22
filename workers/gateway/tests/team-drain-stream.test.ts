import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Deferred, Effect, Fiber, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { check, fenced } from "iii-effect-adapters/generation";
import { startRuntime } from "iii-effect-adapters/pool-runtime";
import { quarter } from "ledger/contracts";
import { test } from "vitest";

import { usageMaintenance } from "../src/team/managed-recovery.ts";
import { openOutbox } from "../src/team/outbox.ts";
import { parseInference } from "../src/team/request.ts";
import { WriterSignals } from "../src/team/writer-signals.ts";
import { accessKey, owner } from "./team-managed-owner.ts";
import { postgres } from "./team-postgres.ts";
import { proxySocket } from "./team-takeover.ts";
import { configFor, directory, vaultFixture } from "./team-vault-fixture.ts";
import { collectSignals } from "./writer-signals.ts";

test("a planned cut delivers the interrupted stream before releasing the lease", async () => {
  await Effect.runPromise(
    Effect.gen(function* cutStream() {
      const sql = yield* SqlClient.SqlClient;
      const config = configFor(yield* directory);
      const proxy = yield* proxySocket(config);
      const { signals, faults } = collectSignals();
      const first = yield* owner(config, yield* vaultFixture, 1).pipe(
        Effect.provideService(WriterSignals, signals)
      );
      const { signal } = new AbortController();
      const session = yield* Effect.promise(
        async () => await first.door.authorize(accessKey(), signal)
      );
      const input = parseInference(
        "/v1/responses",
        Buffer.from(JSON.stringify({ model: "version", stream: true })),
        false
      );
      assert.ok(input);
      const sent = Promise.withResolvers<undefined>();
      const result = session.dispatch(input, {
        signal,
        write: async () => {
          sent.resolve(undefined);
          await Promise.resolve();
        },
      });
      const interrupted = assert.rejects(result);
      yield* Effect.promise(async () => {
        await sent.promise;
      });
      const pending = yield* sql<{
        delivery: string;
      }>`SELECT delivery FROM gateway_outbox WHERE NOT ready`;
      assert.equal(pending.length, 1);
      first.service.interruptUnsafe();
      yield* Effect.yieldNow.pipe(
        Effect.repeat({ while: () => !first.status.draining })
      );
      yield* first.scheduler.adjust(3999);
      yield* check(first.token);
      assert.equal(first.service.pollUnsafe(), undefined);
      yield* first.scheduler.adjust(1);
      yield* first.stopped;
      yield* Effect.promise(
        async () => await Promise.all([interrupted, proxy.aborted])
      );
      assert.equal(yield* Effect.isFailure(check(first.token)), true);
      assert.deepEqual(yield* sql`SELECT delivery FROM gateway_outbox`, []);
      assert.deepEqual(
        yield* sql`SELECT delivery,turn->>'status' AS status,turn->'input' AS input,turn->'output' AS output FROM ledger_attempts`,
        [{ ...pending[0], status: "interrupted", input: null, output: null }]
      );
      assert.deepEqual(proxy.attempts, ["one"]);
      assert.deepEqual(faults, []);
    }).pipe(Effect.scoped, Effect.provide(postgres))
  );
});

test("a cut between throttle settlement and readmission leaves the lease to expire", async () => {
  await Effect.runPromise(
    Effect.gen(function* pendingRetry() {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE SCHEMA fixture`;
      yield* sql`CREATE TABLE fixture.instant (millis bigint)`;
      yield* sql`INSERT INTO fixture.instant VALUES (${quarter - 1})`;
      yield* sql`CREATE FUNCTION fixture.clock_timestamp() RETURNS timestamptz
        LANGUAGE sql AS 'SELECT to_timestamp(millis / 1000.0) FROM fixture.instant'`;
      yield* sql`SET search_path TO public, fixture, pg_catalog`;
      const at = (time: number) =>
        sql`UPDATE fixture.instant SET millis=${time}`.pipe(
          Effect.andThen(TestClock.setTime(time))
        );
      yield* at(quarter - 1);
      const ready =
        yield* Deferred.make<Effect.Success<ReturnType<typeof openOutbox>>>();
      const runtime = yield* startRuntime({
        pool: "example",
        owner: randomUUID(),
        ttlMs: 6 * quarter,
        renewMs: 2 * quarter,
        drainMs: 90_000,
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
        confirmSettled: Deferred.await(ready).pipe(
          Effect.flatMap((writer) => writer.confirmSettled)
        ),
      });
      const writer = yield* Deferred.await(ready);
      yield* at(quarter + 1000);
      const id = randomUUID();
      const settled = yield* Deferred.make<undefined>();
      const ticket = { id, provider: "lab", model: "version", peakStreams: 1 };
      const call = yield* Effect.forkChild(
        runtime.run(
          Effect.gen(function* retry() {
            yield* fenced(runtime.token, writer.begin(ticket, "blue", id, 0));
            yield* fenced(
              runtime.token,
              writer.finish(id, "throttled", undefined, "reselecting")
            );
            yield* Deferred.succeed(settled, undefined);
            return yield* Effect.never;
          }),
          "settles"
        )
      );
      yield* Deferred.await(settled);
      yield* at(2 * quarter + 2000);
      yield* writer.beginDrain;
      const drain = yield* Effect.forkChild(runtime.drain, {
        startImmediately: true,
      });
      yield* TestClock.adjust(85_000);
      yield* Fiber.join(drain);
      yield* Fiber.await(call);
      yield* check(runtime.token);
      assert.deepEqual(yield* sql`SELECT delivery, ready FROM gateway_outbox`, [
        { delivery: id, ready: false },
      ]);
      assert.deepEqual(yield* sql`SELECT bucket FROM ledger_intervals`, []);
    }).pipe(
      Effect.scoped,
      Effect.provide(Layer.merge(postgres, TestClock.layer()))
    )
  );
});
