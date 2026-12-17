// Supply an empty disposable PostgreSQL SqlClient, an isolated iii worker and a fresh
// Events recorder with the same administrative signing key. Never target a shared store.
import assert from "node:assert/strict";

import { Effect, Result, Schedule } from "effect";
import { SqlClient } from "effect/sql";
import { call, CallFailed, testLayer } from "iii-effect";

import {
  adminAuditStatus,
  deliverAdminAudit,
  initializeAdminAudit,
  initializeAdminAuditInTransaction,
  recordAdminAudit,
} from "../src/admin.ts";
import { search } from "../src/contracts.ts";

const keyChange = { operation: "key.revoke", outcome: "applied" } as const;
const enqueue = recordAdminAudit(keyChange);
const publish = deliverAdminAudit(Effect.void);
const lostReply = testLayer({
  intercept: ({ functionId }) =>
    Effect.fail(
      new CallFailed({
        functionId,
        code: "TIMEOUT",
        message: "synthetic reply lost",
      })
    ),
});

export const verifyAdminAudit = Effect.gen(function* verifyAdminAudit() {
  const sql = yield* SqlClient.SqlClient;
  assert.deepEqual(
    yield* sql`SELECT tablename FROM pg_tables WHERE schemaname='public'`,
    []
  );
  yield* Effect.all(
    Array.from({ length: 8 }, (_, i) =>
      i % 2 === 0
        ? initializeAdminAudit
        : sql.withTransaction(initializeAdminAuditInTransaction)
    ),
    { concurrency: "unbounded" }
  );
  const empty = { pending: false, degraded: false };
  assert.deepEqual(yield* adminAuditStatus, empty);
  const extra = { ...keyChange, actor: "synthetic-private-detail" };
  assert.equal((yield* Effect.flip(recordAdminAudit(extra))).reason, "invalid");
  assert.ok(
    Result.isFailure(
      yield* Effect.result(
        sql.withTransaction(
          enqueue.pipe(Effect.andThen(Effect.fail("rolled back")))
        )
      )
    )
  );
  assert.deepEqual(yield* adminAuditStatus, empty);

  // Six older changes cannot be acknowledged. Even with one second between
  // attempts, the first one becoming eligible again must not displace the seventh.
  yield* sql`INSERT INTO events_admin_outbox(operation,outcome,occurred_at)
    SELECT 'account.retire','uncertain',clock_timestamp()-interval '1 hour' FROM generate_series(1,6)`;
  yield* sql.withTransaction(enqueue);
  assert.deepEqual(yield* adminAuditStatus, { pending: true, degraded: true });
  for (let i = 0; i < 6; i += 1) {
    const failure = yield* Effect.flip(publish.pipe(Effect.provide(lostReply)));
    assert.equal(failure.reason, "unavailable");
    yield* sql`UPDATE events_admin_outbox SET retry_at=retry_at-interval '1 second', occurred_at=occurred_at-interval '1 second' `;
  }
  const [ready] = yield* sql<{
    due: boolean;
  }>`SELECT min(retry_at)<=clock_timestamp() AS due FROM events_admin_outbox`;
  assert.equal(ready?.due, true);
  const stale = deliverAdminAudit(Effect.fail("lease lost"));
  assert.equal((yield* Effect.flip(stale)).reason, "unavailable");
  assert.deepEqual(
    yield* sql`SELECT attempts FROM events_admin_outbox WHERE operation='key.revoke'`,
    [{ attempts: 0 }]
  );
  assert.equal(yield* publish, 0);
  const [pending] = yield* sql<{
    delivery: string;
  }>`SELECT delivery::text FROM events_admin_outbox WHERE operation='key.revoke' AND attempts=1`;
  assert.ok(pending);
  const query = call(search, {
    where: [{ field: "delivery", equals: pending.delivery }],
  });
  const result = yield* query.pipe(
    Effect.repeat({
      schedule: Schedule.spaced("100 millis"),
      while: (value) => value.events.length === 0,
    }),
    Effect.timeout("10 seconds")
  );
  assert.equal(result.events.length, 1);
  const [hit] = result.events;
  assert.equal(hit?.event.operation, "key.revoke");
  assert.equal(hit?.event.outcome, "applied");
  assert.equal(hit?.trace, undefined);
  assert.equal(hit?.sessions, undefined);
  assert.deepEqual(Object.keys(hit?.event ?? {}).toSorted(), [
    "action",
    "at",
    "delivery",
    "operation",
    "outcome",
  ]);

  // Lose a search reply, then recover the receipt without repeating the mutation.
  const due = sql`UPDATE events_admin_outbox SET retry_at=clock_timestamp()-interval '2 hours' WHERE operation='key.revoke'`;
  yield* due;
  assert.equal(
    (yield* Effect.flip(publish.pipe(Effect.provide(lostReply)))).reason,
    "unavailable"
  );
  yield* due;
  assert.equal(yield* publish, 1);
  assert.equal((yield* query).events.length, 1);
  assert.deepEqual(
    yield* sql`SELECT count(*)::integer AS n FROM events_admin_outbox`,
    [{ n: 6 }]
  );
  yield* sql`DELETE FROM events_admin_outbox WHERE operation='account.retire'`;
  assert.deepEqual(yield* adminAuditStatus, empty);
});
