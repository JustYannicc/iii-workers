import assert from "node:assert/strict";

import { Deferred, Effect, Fiber } from "effect";
import { SqlClient } from "effect/sql";
import { waitFor } from "iii-effect";
import { test } from "vitest";

import { parseInference } from "../src/team/request.ts";
import { accessKey, owner } from "./team-managed-owner.ts";
import { postgres } from "./team-postgres.ts";
import { proxySocket } from "./team-takeover.ts";
import { configFor, directory, vaultFixture } from "./team-vault-fixture.ts";

test.each(["renew", "expire"])(
  "an active response stalls at the next chunk until the writer can %s",
  async (ending) => {
    await Effect.runPromise(
      Effect.gen(function* streaming() {
        const config = {
          ...configFor(yield* directory),
          ttlMs: 30_000,
          renewMs: 5000,
          pauseMs: 10_000,
          totalMs: 60_000,
        };
        const proxy = yield* proxySocket(config);
        const opened = yield* Deferred.make<BigInt64Array>();
        const active = yield* owner(
          config,
          yield* vaultFixture,
          1,
          (runtime) => {
            assert.ok(runtime.confirmation);
            return Deferred.succeed(opened, runtime.confirmation).pipe(
              Effect.andThen(Effect.never)
            );
          }
        );
        const cell = yield* Deferred.await(opened);
        const request = parseInference(
          "/v1/responses",
          Buffer.from('{"model":"version","stream":true}'),
          false
        );
        assert.ok(request);
        const output: string[] = [];
        const pending = yield* Effect.forkChild(
          Effect.tryPromise({
            try: async (signal) => {
              const caller = await active.door.authorize(accessKey(), signal);
              return await caller.dispatch(request, {
                signal,
                write: async (bytes) => {
                  output.push(Buffer.from(bytes).toString());
                  await Promise.resolve();
                },
              });
            },
            catch: () => "closed" as const,
          }).pipe(Effect.result)
        );
        yield* waitFor("first chunk forwarded", () => output.length === 1);
        const sql = yield* SqlClient.SqlClient;
        const holding = yield* Deferred.make<undefined>();
        const held = yield* Effect.forkChild(
          sql.reserve.pipe(
            Effect.andThen(Deferred.succeed(holding, undefined)),
            Effect.andThen(Effect.never),
            Effect.scoped
          )
        );
        yield* Deferred.await(holding);
        yield* active.elapsed.adjust(10_000);
        proxy.resume();
        yield* waitFor(
          "stream waits for renewal",
          () => Atomics.load(cell, 0) === 0n
        );
        yield* active.elapsed.adjust(5000);
        yield* active.scheduler.adjust(5000);
        yield* active.elapsed.adjust(ending === "renew" ? 5000 : 10_000);
        assert.equal(output.length, 1);
        assert.equal(pending.pollUnsafe(), undefined);
        yield* Fiber.interrupt(held);
        yield* active.scheduler.adjust(250);
        const result = yield* Fiber.join(pending);
        assert.deepEqual(proxy.attempts, ["one"]);
        if (ending === "expire") {
          assert.equal(result._tag, "Failure");
          assert.equal(output.length, 1);
          yield* active.stopped;
          return;
        }
        assert.equal(result._tag, "Success");
        assert.equal(
          output.join(""),
          `${'data: {"type":"response.output_text.delta","delta":"first"}\n\n'.repeat(2)}data: {"type":"response.completed"}\n\n`
        );
        assert.deepEqual(
          yield* sql`SELECT ready,turn->>'status' AS status FROM gateway_outbox`,
          [{ ready: true, status: "ok" }]
        );
        yield* Fiber.interrupt(active.service);
      }).pipe(Effect.scoped, Effect.provide(postgres))
    );
  }
);
