// The accounts taken out are asked behind the route state's lock, and only once a
// request needs them. Whatever is wrong with that question says nothing to others.
import "iii-effect/private";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Effect, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import {
  acquire,
  check,
  createLeaseTable,
} from "iii-effect-adapters/generation";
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
  const state = { asked: 0, broken: false, full: false, sent: 0 };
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
            resetAt: observedAt + window.periodMs - 1000,
          })),
        },
      ];
    }),
    grantExclusions: Effect.suspend(() => {
      state.asked += 1;
      return sql`SELECT 1 / ${state.broken ? 0 : 1}::int`.pipe(Effect.as([]));
    }),
  });
  yield* router.initialize;
  yield* router.recover;
  const run = Effect.runPromiseWith(
    yield* Effect.context<SqlClient.SqlClient>()
  );
  const signal = AbortSignal.timeout(20_000);
  // The same each time, or the pool takes it for another person's key.
  const expiresAt = Date.now() + 60_000;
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
          expiresAt,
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
  state.asked = 0;
  return { ask, outbox, sql, state };
});

test("an unknown model and a full account are told as what they are", async () => {
  await Effect.runPromise(
    Effect.gen(function* keepReasons() {
      const { ask, outbox, sql, state } = yield* writer;
      state.broken = true;
      const unknown = yield* ask("no-such-model");
      assert.equal(unknown?.status, 404);
      assert.equal(unknown.code, "model_unavailable");
      assert.equal(state.asked, 0, "nobody needed the exclusions");
      // Who needs them gets no account while they cannot be read.
      assert.equal((yield* ask(route.model))?.status, 503);
      assert.equal(state.sent, 0);

      state.broken = false;
      state.full = true;
      const full = yield* ask(route.model);
      assert.equal(full?.status, 429);
      assert.equal(full.code, "capacity");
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

test("a request asks for the exclusions twice, before its account and before sending", async () => {
  await Effect.runPromise(
    Effect.gen(function* askTwice() {
      const { ask, state } = yield* writer;
      assert.equal(yield* ask(route.model), undefined);
      assert.deepEqual(
        { asked: state.asked, sent: state.sent },
        { asked: 2, sent: 1 }
      );
    }).pipe(Effect.provide(postgres))
  );
});
