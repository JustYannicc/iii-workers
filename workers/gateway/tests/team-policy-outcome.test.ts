import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Clock, Effect, Fiber, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { initializeAdminAudit } from "events/admin";
import { waitFor } from "iii-effect";
import {
  acquire,
  check,
  createLeaseTable,
} from "iii-effect-adapters/generation";
import { test } from "vitest";

import { makeRouter, shareInventory } from "../src/routing/router.ts";
import { setEnabledStep } from "../src/team/managed-models.ts";
import { route } from "./team-dispatch-fixture.ts";
import { ADMIN, principal } from "./team-managed-admin-fixture.ts";
import { postgres } from "./team-postgres.ts";

test("row 11 reports only committed revisions across slow reads, rollback and lost runtime replies", async () => {
  await Effect.runPromise(
    Effect.gen(function* exercise() {
      const sql = yield* SqlClient.SqlClient;
      yield* createLeaseTable;
      const token = yield* acquire("example", randomUUID(), 60_000);
      yield* initializeAdminAudit;
      const clock = yield* TestClock.make();
      const at = Date.now();
      yield* clock.setTime(at);
      const who = principal("operator", true);
      let reads = 0;
      let delay = 0;
      const inventory = shareInventory(
        Effect.suspend(() => {
          reads += 1;
          return delay < 0
            ? Effect.fail("offline")
            : (delay === 0 ? Effect.void : Effect.sleep(delay)).pipe(
                Effect.as([{ ...route, observedAt: at, windows: [] }])
              );
        })
      );
      const router = makeRouter({
        ...token,
        check: check(token),
        key: Redacted.make(randomUUID()),
        maxAgeMs: 60_000,
        maxWaitMs: 1000,
        maxQueue: 2,
        pinMs: 1000,
        inventory: inventory.read,
      });
      yield* router.initialize;
      const context = yield* Effect.context<SqlClient.SqlClient>();
      const run = Effect.runPromiseWith(context);
      const step = setEnabledStep({
        router,
        run: async (task, signal) => {
          const result = await run(
            Effect.provideService(task, Clock.Clock, clock),
            { signal }
          );
          if (delay === 12_000) {
            throw new Error("runtime lost the reply");
          }
          return result;
        },
        access: { verifySession: async () => await Promise.resolve(who) },
        now: () => clock.currentTimeMillisUnsafe(),
        maxReplyBytes: 16_384,
      });
      const change = (millis: number, revision: number) =>
        Effect.gen(function* submit() {
          delay = millis;
          const start = clock.currentTimeMillisUnsafe();
          const request = yield* Effect.forkChild(
            Effect.promise(
              async (signal) =>
                await step.run(
                  who,
                  ADMIN,
                  {
                    provider: route.provider,
                    model: route.model,
                    enabled: revision > 0,
                    revision,
                  },
                  signal,
                  () => 15_000 - (clock.currentTimeMillisUnsafe() - start)
                )
            )
          );
          if (millis > 0) {
            yield* waitFor(
              "policy inventory and preflight deadline",
              () => clock.stateUnsafe().sleeps.length === 2
            );
            yield* clock.adjust(Math.min(millis, 13_000));
          }
          return yield* Fiber.join(request);
        });
      for (const millis of [-1, 19_000]) {
        assert.deepEqual(yield* change(millis, 0), {
          answer: { status: 503, code: "managed_unavailable", retryAfter: 1 },
          journal: true,
        });
      }
      assert.deepEqual(yield* change(12_000, 0), {
        data: Buffer.from('{"revision":1}'),
        journal: false,
      });
      // The afterCommit callback has been registered when the state update fails.
      yield* sql`ALTER TABLE gateway_route_state ADD CHECK ((body::jsonb->>'revision')::int < 2)`;
      const rolledBack = yield* change(0, 1);
      assert.ok("answer" in rolledBack && rolledBack.answer.status !== 200);
      assert.equal(reads, 4);
      assert.deepEqual(
        yield* sql`SELECT revision::int, enabled FROM gateway_policy_audit`,
        [{ revision: 1, enabled: false }]
      );
      assert.deepEqual(
        yield* sql`SELECT operation,outcome FROM events_admin_outbox`,
        [{ operation: "model.disable", outcome: "applied" }]
      );
      assert.deepEqual(
        yield* sql`SELECT (body::jsonb->>'revision')::int AS revision FROM gateway_route_state`,
        [{ revision: 1 }]
      );
    }).pipe(Effect.scoped, Effect.provide(postgres))
  );
});
