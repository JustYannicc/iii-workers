// The accounts taken out are asked beside the route state's lock. If PostgreSQL
// refuses that statement, only who needs the answer may fail for it.
import "iii-effect/private";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Effect, Redacted, Schema } from "effect";
import { SqlClient } from "effect/sql";
import {
  acquire,
  check,
  createLeaseTable,
} from "iii-effect-adapters/generation";
import { question } from "iii-effect-adapters/questions";
import { test } from "vitest";

import { makeRouter } from "../src/routing/router.ts";
import { authorization } from "../src/team/dispatch.ts";
import { openOutbox } from "../src/team/outbox.ts";
import { parseInference } from "../src/team/request.ts";
import { route } from "./team-dispatch-fixture.ts";
import { postgres } from "./team-postgres.ts";

const writer = Effect.gen(function* openWriter() {
  const sql = yield* SqlClient.SqlClient;
  yield* createLeaseTable;
  const pool = randomUUID();
  const token = yield* acquire(pool, randomUUID(), 60_000);
  const outbox = yield* openOutbox(token);
  const state = { alone: 0, broken: false, full: false, sent: 0, together: 0 };
  const router = makeRouter({
    pool,
    generation: token.generation,
    check: check(token),
    lease: token,
    key: Redacted.make(randomUUID()),
    maxAgeMs: 60_000,
    maxQueue: 1,
    maxWaitMs: 5000,
    pinMs: 300_000,
    inventory: Effect.sync(() => {
      const observedAt = Date.now() - 100;
      return [
        {
          ...route,
          observedAt,
          windows: route.windows.map((window) => ({
            ...window,
            observedAt,
            remaining: state.full ? 0 : window.remaining,
            resetAt: observedAt + 600_000,
          })),
        },
      ];
    }),
    grantExclusions: Effect.sync(() => {
      state.alone += 1;
      return [];
    }),
    exclusions: question(
      (client) => {
        state.together += 1;
        return state.broken
          ? client`SELECT 1 / (SELECT 0) AS one`
          : client`SELECT 1 AS one`;
      },
      Schema.Unknown,
      () => Effect.succeed([])
    ),
  });
  yield* router.initialize;
  yield* router.recover;
  const run = Effect.runPromiseWith(
    yield* Effect.context<SqlClient.SqlClient>()
  );
  const signal = AbortSignal.timeout(20_000);
  const authorize = authorization({
    router,
    outbox,
    stopped: () => false,
    fresh: () => true,
    fault: (phase) => Effect.die(new Error(`Unresolved write: ${phase}`)),
    restored: Effect.succeed(true),
    check: check(token),
    reserve: { basisPoints: 1, micros: 1, tokens: 10 },
    run: async (task, abort) => await run(task, { signal: abort }),
    access: {
      verify: async () =>
        await Promise.resolve({
          admin: false,
          caller: "caller",
          credential: "credential",
          entitlements: [],
          expiresAt: Date.now() + 60_000,
          maxConcurrent: 1,
          team: "blue",
        }),
    },
    proxy: {
      dispatch: async () => {
        state.sent += 1;
        return await Promise.resolve(
          Response.json({ usage: { input_tokens: 1, output_tokens: 1 } })
        );
      },
    },
  });
  const ask = (model: string) =>
    Effect.promise(async () => {
      const request = parseInference(
        "/v1/responses",
        Buffer.from(JSON.stringify({ model })),
        false
      );
      assert.ok(request);
      const caller = await authorize(randomUUID(), signal);
      return await caller.dispatch(request, {
        signal,
        write: async () => {
          await Promise.resolve();
        },
      });
    });
  state.alone = 0;
  state.together = 0;
  return { ask, outbox, sql, state };
});

test("a refused statement beside the lock keeps every other answer as it is", async () => {
  await Effect.runPromise(
    Effect.gen(function* keepReasons() {
      const { ask, outbox, sql, state } = yield* writer;
      state.broken = true;
      const unknown = yield* ask("no-such-model");
      assert.equal(unknown?.status, 404);
      assert.equal(unknown.code, "model_unavailable");
      assert.equal(state.alone, 0, "nobody needed the exclusions");

      state.full = true;
      const full = yield* ask(route.model);
      assert.equal(full?.status, 429);
      assert.equal(full.code, "capacity");
      assert.equal(state.alone, 1);
      // And the refusal is written down.
      assert.equal(yield* outbox.writeRefusals, 1);
      assert.deepEqual(
        yield* sql`SELECT turn->>'status' AS status, ready FROM gateway_outbox`,
        [{ ready: true, status: "denied" }]
      );
      assert.equal(state.sent, 0);
    }).pipe(Effect.provide(postgres))
  );
});

test("nobody asks twice while PostgreSQL answers", async () => {
  await Effect.runPromise(
    Effect.gen(function* askOnce() {
      const { ask, state } = yield* writer;
      assert.equal(yield* ask(route.model), undefined);
      assert.equal(state.sent, 1);
      // Once for the admission and once for the last check before sending.
      assert.deepEqual(
        { alone: state.alone, together: state.together },
        { alone: 0, together: 2 }
      );
    }).pipe(Effect.provide(postgres))
  );
});
