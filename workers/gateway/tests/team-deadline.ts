import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Clock, Deferred, Effect, Fiber, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { waitFor } from "iii-effect";
import {
  acquire,
  check,
  createLeaseTable,
} from "iii-effect-adapters/generation";
import { privateSql } from "iii-effect-adapters/private-sql";
import { bucketTime } from "ledger/contracts";
import { retentionTime } from "ledger/ingest";
import { maxTeamRequestMs } from "ledger/request-lifetime";
import type { Route } from "pool-routing";

import { makeRouter } from "../src/routing/router.ts";
import { authorization } from "../src/team/dispatch.ts";
import { openOutbox } from "../src/team/outbox.ts";
import { parseInference } from "../src/team/request.ts";

const route = (account: string, observedAt: number): Route => ({
  account,
  observedAt,
  model: "tiny",
  provider: "lab",
  aliases: [],
  billing: "quota",
  healthy: true,
  connected: true,
  restriction: null,
  maxStreams: 2,
  windows: [
    {
      bucket: account,
      unit: "requests",
      limit: 10,
      remaining: 10,
      kind: "quota",
      shared: false,
      observedAt,
      resetAt: observedAt + maxTeamRequestMs,
      periodMs: maxTeamRequestMs,
    },
  ],
});

export const deadline = (mode: "stream" | "retry" | "queued") =>
  Effect.gen(function* transportDeadline() {
    const sql = yield* SqlClient.SqlClient;
    yield* createLeaseTable;
    const start = bucketTime(yield* retentionTime) + 1000;
    yield* sql`CREATE SCHEMA fixture`;
    yield* sql`CREATE TABLE fixture.instant (millis bigint)`;
    yield* sql`INSERT INTO fixture.instant VALUES (${start})`;
    yield* sql`CREATE FUNCTION fixture.clock_timestamp() RETURNS timestamptz
    LANGUAGE sql AS 'SELECT to_timestamp(millis / 1000.0) FROM fixture.instant'`;
    yield* sql`SET search_path TO public, fixture, pg_catalog`;
    yield* TestClock.setTime(start);
    const until = start + maxTeamRequestMs;
    const token = yield* acquire("example", randomUUID(), 2 * maxTeamRequestMs);
    const guard = check(token);
    const outbox = yield* openOutbox(token);
    const router = makeRouter({
      pool: token.pool,
      generation: token.generation,
      check: guard,
      key: Redacted.make(randomUUID()),
      maxAgeMs: 60_000,
      maxQueue: 1,
      maxWaitMs: maxTeamRequestMs,
      pinMs: 60_000,
      inventory: Effect.succeed([route("one", start), route("two", start)]),
    });
    yield* router.initialize;
    yield* router.recover;
    const run = Effect.runPromiseWith(
      yield* Effect.context<SqlClient.SqlClient>()
    );
    const principal = {
      caller: randomUUID(),
      credential: randomUUID(),
      team: "team",
      maxConcurrent: 1,
      admin: false,
      expiresAt: until + 1,
      entitlements: [],
    };
    const stop = new AbortController();
    const throttle = Promise.withResolvers<Response>();
    const calls: string[] = [];
    const faults: string[] = [];
    const auth = authorization({
      router,
      outbox,
      check: guard,
      access: { verify: async () => await Promise.resolve(principal) },
      restored: Effect.succeed(true),
      stopped: () => false,
      fresh: () => true,
      reserve: { tokens: 1, micros: 1, basisPoints: 1 },
      fault: (phase) =>
        Effect.sync(() => {
          faults.push(phase);
        }),
      run: async (task, signal) => await run(privateSql(task), { signal }),
      proxy: {
        dispatch: async (ticket, _path, _body, signal) => {
          calls.push(ticket.account);
          if (mode !== "stream" && calls.length === 1) {
            return await throttle.promise;
          }
          return new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(
                  Buffer.from(
                    'data: {"type":"response.output_text.delta","delta":"x"}\n\n'
                  )
                );
                signal?.addEventListener(
                  "abort",
                  () => {
                    controller.close();
                  },
                  { once: true }
                );
              },
            }),
            { headers: { "content-type": "text/event-stream" } }
          );
        },
      },
    });
    const input = parseInference(
      "/v1/responses",
      Buffer.from('{"model":"tiny","stream":true}'),
      false
    );
    assert.ok(input);
    const session = yield* Effect.promise(
      async () => await auth(randomUUID(), stop.signal)
    );
    let ended = false;
    let streaming = false;
    const pending = session
      .dispatch(input, {
        signal: stop.signal,
        write: async () => {
          streaming = true;
          await Promise.resolve();
        },
      })
      .then(() => true)
      .catch(() => stop.signal.aborted)
      .finally(() => {
        ended = true;
      });
    yield* waitFor("the first relay", () => calls.length === 1 || ended);
    assert.equal(calls.length, 1);
    yield* TestClock.adjust(1000);
    // Hold the admission queue before the first response requests a retry.
    const entered = yield* Deferred.make<undefined>();
    const release = yield* Deferred.make<undefined>();
    const hold =
      mode === "queued"
        ? yield* Effect.forkChild(
            router
              .admit(
                {
                  principal,
                  model: "tiny",
                  estimate: { requests: 1 },
                  verify: Deferred.succeed(entered, undefined).pipe(
                    Effect.andThen(Deferred.await(release)),
                    Effect.andThen(Effect.fail("refused"))
                  ),
                },
                () => Effect.die(new Error("unexpected admission"))
              )
              .pipe(Effect.result)
          )
        : undefined;
    if (hold) {
      yield* Deferred.await(entered);
    }
    throttle.resolve(new Response(null, { status: 429 }));
    yield* hold
      ? TestClock.testClockWith((clock) =>
          waitFor("retry queue wait", () =>
            clock.stateUnsafe().sleeps.some(([at]) => at === until + 1000)
          )
        )
      : waitFor("stream", () => streaming || ended);
    yield* sql`UPDATE fixture.instant SET millis=${until}`;
    yield* TestClock.setTime(until);
    stop.abort();
    yield* waitFor("settlement after the transport deadline", () => ended, {
      within: "2 seconds",
    });
    assert.ok(yield* Effect.promise(async () => await pending));
    if (hold) {
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(hold);
    }
    assert.equal(yield* Clock.currentTimeMillis, until);
    assert.deepEqual(faults, []);
    assert.equal(calls.length, mode === "retry" ? 2 : 1);
    assert.equal(new Set(calls).size, calls.length);
    assert.ok((yield* router.snapshot).streams.every((row) => row.count === 0));
    assert.equal(yield* outbox.flush, calls.length);
    assert.equal(yield* outbox.flush, 0);
    const rows =
      yield* sql`SELECT turn->>'status' AS status, turn->'final' AS final FROM ledger_attempts ORDER BY turn->>'status'`;
    const interrupted = { status: "interrupted", final: true };
    const expected = {
      queued: [{ status: "throttled", final: true }],
      stream: [interrupted],
      retry: [interrupted, { status: "throttled", final: false }],
    };
    assert.deepEqual(rows, expected[mode]);
    return rows;
  });
