import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Effect, Layer, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import {
  acquire,
  check,
  createLeaseTable,
} from "iii-effect-adapters/generation";
import { privateSql } from "iii-effect-adapters/private-sql";
import { bucketTime, quarter } from "ledger/contracts";
import type { Seal } from "ledger/contracts";
import { retentionTime } from "ledger/ingest";
import { operations } from "ledger/queries";
import { test } from "vitest";

import { makeRouter } from "../src/routing/router.ts";
import { authorization } from "../src/team/dispatch.ts";
import { openOutbox } from "../src/team/outbox.ts";
import { parseInference } from "../src/team/request.ts";
import type { Refusal } from "../src/team/transport.ts";
import { fixture, route } from "./team-dispatch-fixture.ts";
import { postgres } from "./team-postgres.ts";

// Control the database and application clocks together. Use real admission,
// settlement, commit callbacks and sealing on one PostgreSQL connection.
const prove = Effect.gen(function* dispatchUsage() {
  const sql = yield* SqlClient.SqlClient;
  yield* createLeaseTable;
  const first = bucketTime(yield* retentionTime) + 2 * quarter;
  yield* sql`CREATE SCHEMA fixture`;
  yield* sql`CREATE TABLE fixture.instant (millis bigint)`;
  yield* sql`INSERT INTO fixture.instant VALUES (${first - quarter})`;
  yield* sql`CREATE FUNCTION fixture.clock_timestamp() RETURNS timestamptz
    LANGUAGE sql AS 'SELECT to_timestamp(millis / 1000.0) FROM fixture.instant'`;
  yield* sql`SET search_path TO public, fixture, pg_catalog`;
  const pool = randomUUID();
  const token = yield* acquire(pool, randomUUID(), 7 * quarter);
  const writer = yield* openOutbox(token);
  const guard = check(token);
  let now = first;
  const setTime = (time: number) =>
    Effect.andThen(
      sql`UPDATE fixture.instant SET millis=${time}`,
      TestClock.setTime(time)
    );
  let denied = false;
  const router = makeRouter({
    pool,
    generation: token.generation,
    key: Redacted.make(randomUUID()),
    check: guard,
    maxAgeMs: 60_000,
    maxQueue: 1,
    maxWaitMs: 5000,
    pinMs: 300_000,
    grantExclusions: Effect.sync(() => (denied ? [route] : [])),
    inventory: Effect.sync(() => [
      {
        ...route,
        observedAt: now,
        windows: route.windows.map((window) => ({
          ...window,
          observedAt: now,
          resetAt: now + 60_000,
        })),
      },
    ]),
  });
  yield* router.initialize;
  yield* router.recover;
  const run = Effect.runPromiseWith(
    yield* Effect.context<SqlClient.SqlClient>()
  );
  const input = parseInference(
    "/v1/responses",
    Buffer.from(JSON.stringify({ model: route.model, user: "client" })),
    false
  );
  assert.ok(input);
  const people = [randomUUID(), randomUUID(), randomUUID()];
  const signal = AbortSignal.timeout(30_000);
  let bucket = first;
  for (const scenario of [
    "completed",
    "denied",
    "ownerless",
    "pause",
    "quota",
  ] as const) {
    now = bucket + 1000;
    yield* setTime(now);
    const expiresAt = now + 60_000;
    for (const [index, caller] of people.entries()) {
      denied = scenario === "denied" && index > 0;
      const omit = scenario === "ownerless" && index === 2;
      const credential = randomUUID();
      const owners: (string | undefined)[] = [];
      let readyChecks = 0;
      const pause = scenario === "pause" && index === 2;
      const throttle = scenario === "quota" && index === 2;
      const authorize = authorization({
        router,
        access: {
          verify: async () =>
            await Promise.resolve({
              caller,
              credential,
              team: "team",
              admin: false,
              maxConcurrent: 1,
              expiresAt,
              entitlements: [],
              directoryRevision: 1,
              directoryHistory: "a".repeat(64),
            }),
        },
        proxy: {
          dispatch: async () =>
            await Promise.resolve(
              throttle
                ? new Response(null, { status: 429 })
                : Response.json({
                    caller: "provider",
                    usage: { input_tokens: 3, output_tokens: 2 },
                  })
            ),
        },
        outbox: {
          begin: writer.begin,
          refuse: writer.refuse,
          finish: (id, status, usage, stage, owner) => {
            owners.push(owner);
            // Simulate a lost owner on the third successful settlement.
            return writer.finish(
              id,
              status,
              usage,
              stage,
              omit ? undefined : owner
            );
          },
        },
        fresh: () => true,
        stopped: () => false,
        fault: (phase) => Effect.die(new Error(phase)),
        restored: Effect.sync(() => {
          readyChecks += 1;
          return !pause || readyChecks === 1;
        }),
        check: guard,
        reserve: { tokens: 1, micros: 1, basisPoints: 1 },
        run: async (task, abort) =>
          await run(privateSql(task), { signal: abort }),
      });
      const result = yield* Effect.promise(
        async (): Promise<Refusal | undefined> => {
          const session = await authorize(randomUUID(), signal);
          return await session.dispatch(input, {
            signal,
            write: async () => {
              await Promise.resolve();
            },
          });
        }
      );
      const expected = throttle ? 429 : undefined;
      assert.equal(result?.status, denied || pause ? 503 : expected);
      if (denied) {
        assert.deepEqual(result, {
          status: 503,
          code: "inventory_unavailable",
          retryAfterSeconds: 5,
        });
        // Nobody who was refused can count as a witness.
        assert.deepEqual(owners, []);
      }
    }
    assert.equal(yield* writer.writeRefusals, scenario === "denied" ? 2 : 0);
    assert.equal(yield* writer.flush, 3);
    if (scenario === "denied") {
      const rows = yield* sql`SELECT turn->>'status' AS status,
          turn->'input' AS input, turn->'output' AS output,
          turn->'cacheRead' AS read, turn->'cacheWrite' AS written, turn->'actualUsd' AS cost
        FROM ledger_attempts WHERE turn->>'status' <> 'ok'`;
      const zero = {
        status: "failed",
        input: 0,
        output: 0,
        read: 0,
        written: 0,
        cost: 0,
      };
      assert.deepEqual(rows, [zero, zero]);
    }
    yield* setTime(bucket + quarter);
    assert.equal(yield* writer.certify, true);
    const [counts] = yield* operations({ from: bucket, to: bucket + quarter });
    assert.equal(counts?.requests, 3);
    assert.equal(
      counts.failures,
      { completed: 0, denied: 2, ownerless: 0, pause: 1, quota: 1 }[scenario]
    );
    assert.equal(counts.blocked, Number(scenario === "quota"));
    assert.equal(counts.throttles, Number(scenario === "quota"));
    const [row] = yield* sql<{
      certificate: Seal;
    }>`SELECT certificate FROM ledger_intervals WHERE bucket=${bucket}`;
    assert.equal(row?.certificate.witnessVersion, 1);
    assert.equal(row.certificate.poolSafe, scenario === "completed", scenario);
    assert.equal(row.certificate.segments, scenario === "completed", scenario);
    for (const caller of people) {
      assert.ok(!JSON.stringify(row).includes(caller));
    }
    bucket += quarter;
  }
});

test("only three verified callers with completed usage certify a dispatch quarter", async () => {
  await Effect.runPromise(
    prove.pipe(Effect.provide(Layer.merge(postgres, TestClock.layer())))
  );
});

test("settlement uses the admission hook's caller even when the earlier principal differs", async () => {
  // Real routing rejects binding drift. Give the hook a distinct marker to
  // distinguish its caller from the earlier, normally equal principal.
  const admissionCaller = randomUUID();
  const owners: (string | undefined)[] = [];
  const { authorize } = fixture(undefined, undefined, {
    fresh: () => true,
    admissionCaller,
    onSettlement: (owner) => {
      owners.push(owner);
    },
  });
  const { signal } = new AbortController();
  const session = await authorize(randomUUID(), signal);
  const input = parseInference(
    "/v1/responses",
    Buffer.from(JSON.stringify({ model: route.model })),
    false
  );
  assert.ok(input);
  assert.equal(
    await session.dispatch(input, {
      signal,
      write: async () => {
        await Promise.resolve();
      },
    }),
    undefined
  );
  assert.deepEqual(owners, [admissionCaller]);
});
