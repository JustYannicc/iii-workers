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

import { makeRouter } from "../src/routing/router.ts";
import { shareRead } from "../src/routing/shared-read.ts";
import { setEnabledStep } from "../src/team/managed-models.ts";
import { route } from "./team-dispatch-fixture.ts";
import { ADMIN, principal } from "./team-managed-admin-fixture.ts";
import { postgres, postgresWithFaults } from "./team-postgres.ts";

test("row 11 reports only committed revisions across slow reads and lost runtime replies", async () => {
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
      const inventory = shareRead(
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
      assert.equal(reads, 3);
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

test.each([
  "policy insert",
  "Events insert",
  "update body",
  "final lease check",
  "serialization at commit",
  "deferred trigger rejection",
  "cancellation before commit",
  "cancellation during rollback cleanup",
  "zero-row update",
  "lost COMMIT reply",
])("row 11 distinguishes rollback from uncertainty on %s", async (fault) => {
  let drop = false;
  let lost = 0;
  const deadline = new AbortController();
  const cancel = fault === "cancellation during rollback cleanup";
  const beforeCommit = fault === "cancellation before commit";
  const db = postgresWithFaults({
    beforeRollbackReply: () => {
      if (cancel) {
        deadline.abort();
      }
    },
    loseCommit: () => {
      if (!drop) {
        return false;
      }
      drop = false;
      lost += 1;
      return true;
    },
  });
  await Effect.runPromise(
    Effect.gen(function* prove() {
      const sql = yield* SqlClient.SqlClient;
      yield* createLeaseTable;
      const token = yield* acquire("example", randomUUID(), 60_000);
      yield* initializeAdminAudit;
      const who = principal("operator", true);
      let checks = 0;
      let initialized = false;
      let reads = 0;
      const router = makeRouter({
        ...token,
        check: Effect.suspend(() => {
          checks += 1;
          if (initialized && beforeCommit && checks === 2) {
            deadline.abort();
            return Effect.never;
          }
          return initialized && fault === "final lease check" && checks === 2
            ? check({ ...token, generation: token.generation + 1 })
            : check(token);
        }),
        key: Redacted.make(randomUUID()),
        inventory: Effect.sync(() => {
          reads += 1;
          return [{ ...route, observedAt: Date.now(), windows: [] }];
        }),
        maxAgeMs: 60_000,
        maxWaitMs: 1000,
        maxQueue: 2,
        pinMs: 1000,
      });
      yield* router.initialize;
      if (fault === "policy insert") {
        yield* sql`ALTER TABLE gateway_policy_audit ADD CHECK (false)`;
      }
      if (fault === "Events insert") {
        yield* sql`ALTER TABLE events_admin_outbox ADD CHECK (false)`;
      }
      if (fault === "update body") {
        yield* sql`ALTER TABLE gateway_route_state ADD CHECK ((body::jsonb->>'revision')::int = 0)`;
      }
      if (fault === "zero-row update") {
        yield* sql`CREATE FUNCTION suppress() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN RETURN NULL; END $$`;
        yield* sql`CREATE TRIGGER suppress BEFORE UPDATE ON gateway_route_state
          FOR EACH ROW EXECUTE FUNCTION suppress()`;
      }
      if (fault === "serialization at commit") {
        yield* sql`CREATE FUNCTION collide() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN RAISE EXCEPTION 'retry' USING ERRCODE='40001'; END $$`;
        yield* sql`CREATE CONSTRAINT TRIGGER collide AFTER INSERT ON gateway_policy_audit
          DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION collide()`;
      }
      if (cancel) {
        yield* sql`CREATE FUNCTION reject_at_commit() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN RAISE EXCEPTION 'failed check' USING ERRCODE='23514'; END $$`;
        yield* sql`CREATE CONSTRAINT TRIGGER reject_at_commit AFTER INSERT ON gateway_policy_audit
          DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION reject_at_commit()`;
      }
      if (fault === "deferred trigger rejection") {
        yield* sql`CREATE FUNCTION reject_change() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN RAISE EXCEPTION 'refused'; END $$`;
        yield* sql`CREATE CONSTRAINT TRIGGER reject_change AFTER INSERT ON gateway_policy_audit
          DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION reject_change()`;
      }
      const run = Effect.runPromiseWith(
        yield* Effect.context<SqlClient.SqlClient>()
      );
      const step = setEnabledStep({
        router,
        run: async (task, signal) => await run(task, { signal }),
        access: { verifySession: async () => await Promise.resolve(who) },
        now: Date.now,
        maxReplyBytes: 16_384,
      });
      initialized = true;
      checks = 0;
      const ambiguous = fault === "lost COMMIT reply";
      drop = ambiguous;
      const result = yield* Effect.promise(
        async (signal) =>
          await step.run(
            who,
            ADMIN,
            {
              provider: route.provider,
              model: route.model,
              enabled: false,
              revision: 0,
            },
            AbortSignal.any([signal, deadline.signal]),
            () => 15_000
          )
      );
      const known =
        fault === "zero-row update"
          ? { status: 409, code: "conflict" }
          : { status: 503, code: "managed_unavailable", retryAfter: 1 };
      const expected = ambiguous
        ? { status: 502, code: "outcome_unknown" }
        : known;
      assert.equal(deadline.signal.aborted, cancel || beforeCommit);
      assert.deepEqual(result, { answer: expected, journal: true });
      assert.equal(reads, 1);
      assert.equal(lost, Number(ambiguous));
      if (fault === "serialization at commit") {
        assert.equal(checks, 8);
      }
      assert.deepEqual(
        yield* sql`SELECT revision::int FROM gateway_policy_audit`,
        ambiguous ? [{ revision: 1 }] : []
      );
      assert.deepEqual(
        yield* sql`SELECT operation FROM events_admin_outbox`,
        ambiguous ? [{ operation: "model.disable" }] : []
      );
      assert.deepEqual(
        yield* sql`SELECT (body::jsonb->>'revision')::int AS revision FROM gateway_route_state`,
        [{ revision: Number(ambiguous) }]
      );
    }).pipe(Effect.provide(db))
  );
});
