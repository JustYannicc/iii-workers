// Run only on an empty disposable loopback database with the Watch test inputs.
import "iii-effect/private";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { PgClient } from "@effect/sql-pg";
import { Effect, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import {
  acquire,
  createLeaseTable,
  fenced,
  release,
  takeOver,
} from "iii-effect-adapters/generation";
import { initialize as ledger } from "ledger/ingest";

import { initializeHistory } from "../src/aliases.ts";
import { expire } from "../src/collector.ts";
import { queueWeek } from "../src/digest.ts";
import { settle } from "../src/dispatch.ts";
import { evaluate } from "../src/incidents.ts";
import { setup } from "../src/monitor.ts";
import type { Target } from "../src/notice.ts";
import { claim } from "../src/outbox.ts";
import { readPolicy, savePolicy } from "../src/policy.ts";
import { collectReadiness } from "../src/readiness.ts";
import { checkUsageSeals } from "../src/usage-seals.ts";

const port = Number(process.env.WATCH_TEST_PORT);
const password = process.env.WATCH_TEST_PASSWORD;
const pool = process.env.POOL_NAME;
assert.ok(
  Number.isInteger(port) && port > 1024 && port <= 65_535 && port !== 5432
);
assert.ok(password !== undefined && password.length > 0);
assert.ok(pool !== undefined && pool.length > 0);
const database = PgClient.layer({
  database: "postgres",
  host: "127.0.0.1",
  username: "postgres",
  port,
  password: Redacted.make(password),
});

// Every call opens a new layer and closes its connections before returning.
type Query<A, E> = Effect.Effect<A, E, SqlClient.SqlClient>;
const run = async <A, E>(query: Query<A, E>) =>
  await Effect.runPromise(query.pipe(Effect.provide(database)));
const inspect = async <A>(
  query: (sql: SqlClient.SqlClient) => Query<A, unknown>
) => await run(SqlClient.SqlClient.use(query));

// Inject only after the write succeeds. An unexpected failure must not
// count as a rollback. A lost reply discards the result after real COMMIT.
const cut = async <A, E>(write: Query<A, E>, committed: boolean) => {
  const lost = new Error("reply lost");
  const fail = Effect.fail(lost);
  const result = await run(
    SqlClient.SqlClient.use((sql) =>
      Effect.result(
        committed
          ? sql.withTransaction(write).pipe(Effect.andThen(fail))
          : sql.withTransaction(write.pipe(Effect.andThen(fail)))
      )
    )
  );
  assert.equal(result._tag, "Failure");
  assert.equal(result.failure, lost);
};

const target: Target = {
  channel: "CTEST",
  functionId: "slack::chat::post-message",
  owner: "Operations",
  providers: ["example"],
  runbookUrl: "https://example.org/check",
  signInUrl: "https://example.org/sign-in",
};
const policy = {
  annualLimit: null,
  failureRate: 0.05,
  otherMonthlyUsd: 0,
  prices: [],
  reserve: 0.2,
  weekStartsOn: 1,
  zone: "UTC",
};
const take = (time: number) =>
  claim({ notices: true, owner: randomUUID(), now: time, leaseMs: 30_000 });
const ttl = 120_000;
const minute = 60_000;
const token = await run(
  Effect.gen(function* prepare() {
    const sql = yield* SqlClient.SqlClient;
    assert.deepEqual(
      yield* sql`SELECT tablename FROM pg_tables WHERE schemaname='public'`,
      []
    );
    yield* createLeaseTable;
    yield* initializeHistory;
    yield* ledger;
    yield* sql`CREATE SCHEMA pool_watch`;
    yield* sql`CREATE VIEW pool_watch.pool_sampling_mode AS
      SELECT pool,owner,generation,'expected'::text AS mode,
      floor(extract(epoch FROM clock_timestamp())*1000)::bigint - 7200000 AS since_ms
      FROM pool_leases`;
    return yield* acquire(pool, randomUUID(), ttl);
  })
);
const folder = mkdtempSync(path.join(tmpdir(), "watch-recovery-"));
const healthFile = path.join(folder, "health.json");
const config = { delivery: target, policy, token, healthFile };
const now = Date.now();
const at = Math.floor(now / minute) * minute;
try {
  const bound = async () =>
    await inspect(
      (sql) => sql`SELECT to_regclass('watch_policy') IS NOT NULL AS ready`
    );
  await cut(setup(config), false);
  assert.deepEqual(await bound(), [{ ready: false }]);
  await cut(setup(config), true);
  assert.deepEqual(await bound(), [{ ready: true }]);
  await run(setup(config));

  const file = path.join(folder, "availability.json");
  writeFileSync(
    file,
    JSON.stringify({
      owner: token.owner,
      checkedAt: now,
      minutes: [{ at, failed: true }],
    }),
    { mode: 0o600 }
  );
  const ingest = collectReadiness(token, file, 36);
  const readiness = async () =>
    await inspect(
      (sql) => sql`SELECT failed FROM watch_availability WHERE at_ms=${at}`
    );
  await cut(ingest, false);
  assert.deepEqual(await readiness(), []);
  await cut(ingest, true);
  assert.deepEqual(await readiness(), [{ failed: true }]);
  await run(ingest);

  await run(fenced(token, savePolicy(policy)));
  const changed = { ...policy, reserve: 0.3 };
  const update = fenced(token, savePolicy(changed));
  await cut(update, false);
  assert.deepEqual(await run(readPolicy), policy);
  await cut(update, true);
  assert.deepEqual(await run(readPolicy), changed);
  await run(update);

  const counts = async () =>
    await inspect(
      (sql) => sql`SELECT
      (SELECT count(*)::int FROM watch_incidents) AS incidents,
      (SELECT count(*)::int FROM watch_outbox) AS events`
    );
  await run(checkUsageSeals(token, at - minute, true));
  const alarm = checkUsageSeals(token, at, true);
  await cut(alarm, false);
  assert.deepEqual(await counts(), [{ incidents: 0, events: 0 }]);
  await cut(alarm, true);
  assert.deepEqual(await counts(), [{ incidents: 1, events: 1 }]);
  await run(alarm);
  assert.deepEqual(await counts(), [{ incidents: 1, events: 1 }]);

  const incident = fenced(
    token,
    evaluate({
      at,
      observedProviders: ["example"],
      signals: [
        {
          provider: "example",
          kind: "capacity",
          severity: "critical",
          details: "All routes unavailable.",
        },
      ],
    })
  );
  await cut(incident, false);
  assert.deepEqual(await counts(), [{ incidents: 1, events: 1 }]);
  await cut(incident, true);
  assert.deepEqual(await counts(), [{ incidents: 2, events: 2 }]);
  await run(incident);
  assert.deepEqual(await counts(), [{ incidents: 2, events: 2 }]);

  await inspect(
    (sql) => sql`INSERT INTO watch_readings VALUES (1,'{}','expired')`
  );
  const purge = fenced(token, expire(2));
  const expired = async () =>
    await inspect((sql) => sql`SELECT 1 AS old FROM watch_readings`);
  await cut(purge, false);
  assert.deepEqual(await expired(), [{ old: 1 }]);
  await cut(purge, true);
  assert.deepEqual(await expired(), []);
  await run(purge);

  // Only the seal warning is a live notice. No external call.
  const attempt = async () =>
    await inspect(
      (sql) => sql`SELECT delivery_id, attempts, status FROM watch_outbox
      WHERE dedupe_key LIKE 'notice:%'`
    );
  const due = Date.now();
  const [pending] = await attempt();
  assert.ok(pending);
  const id = pending.delivery_id;
  await cut(fenced(token, take(due)), false);
  assert.deepEqual(await attempt(), [
    { delivery_id: id, attempts: 0, status: "pending" },
  ]);
  await cut(fenced(token, take(due)), true);
  assert.deepEqual(await attempt(), [
    { delivery_id: id, attempts: 1, status: "claimed" },
  ]);
  await run(release(token));
  const next = await run(takeOver(token, randomUUID(), ttl));
  await run(setup({ ...config, token: next }));
  assert.deepEqual(await readiness(), [{ failed: true }]);
  assert.deepEqual(await run(readPolicy), changed);
  assert.equal(await run(fenced(next, take(due + 29_999))), undefined);
  const item = await run(fenced(next, take(due + 30_000)));
  assert.ok(item && item.eventId === id && item.attempt === 2);
  const receipt = settle(next, item, { kind: "sent", threadTs: "123.456" });
  await cut(receipt, false);
  assert.deepEqual(await attempt(), [
    { delivery_id: id, attempts: 2, status: "claimed" },
  ]);
  const retry = await run(fenced(next, take(item.leaseUntil)));
  assert.ok(retry && retry.eventId === id && retry.attempt === 3);
  assert.equal(await run(receipt), false);
  await cut(settle(next, retry, { kind: "sent", threadTs: "123.456" }), true);
  assert.deepEqual(await attempt(), [
    { delivery_id: id, attempts: 3, status: "sent" },
  ]);
  assert.equal(await run(fenced(next, take(retry.leaseUntil))), undefined);
  assert.deepEqual(
    await inspect(
      (sql) => sql`SELECT thread_ts FROM watch_incidents
      WHERE thread_ts IS NOT NULL AND last_notified_at IS NOT NULL`
    ),
    [{ thread_ts: "123.456" }]
  );
  const digest = queueWeek(next, target, "UTC", Date.UTC(2026, 1, 4, 12));
  await cut(digest, false);
  assert.deepEqual(await counts(), [{ incidents: 2, events: 2 }]);
  await cut(digest, true);
  assert.deepEqual(await counts(), [{ incidents: 2, events: 3 }]);
  await run(digest);
  assert.deepEqual(await counts(), [{ incidents: 2, events: 3 }]);

  await run(release(next));
} finally {
  rmSync(folder, { recursive: true, force: true });
}
