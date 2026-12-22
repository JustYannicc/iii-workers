import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";

import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import {
  acquire,
  createLeaseTable,
  release,
  takeOver,
} from "iii-effect-adapters/generation";
import type { Generation } from "iii-effect-adapters/generation";
import { initialize as ledger } from "ledger/ingest";
import { afterAll, onTestFinished, test } from "vitest";

import { initializeHistory } from "../src/aliases.ts";
import { openIncidents } from "../src/incidents.ts";
import { setup } from "../src/monitor.ts";
import { Notice } from "../src/notice.ts";
import { boundary, quarter } from "../src/page-quarters.ts";
import { pageStatus } from "../src/page-status.ts";
import { sealStatus } from "../src/usage-seals.ts";
import {
  captureMinute,
  directory,
  fire,
  pool,
  task,
  tick,
} from "./support/monitor-history.ts";
import { pgliteClient, startPostgres } from "./support/pglite.ts";

const first = Date.UTC(2026, 1, 2);
test("allow the opening quarter and five whole quarters of delay beyond the first close", () => {
  const started = first - 1;
  const due = first + 6 * quarter;
  for (const last of [null, first - 10 * quarter]) {
    assert.equal(sealStatus({ now: due - 1, started, last }), undefined);
    assert.deepEqual(sealStatus({ now: due, started, last }), { since: first });
  }
  assert.deepEqual(sealStatus({ now: due, started, last: first }), {
    since: null,
  });
  assert.deepEqual(sealStatus({ now: due + quarter, started, last: first }), {
    since: first + quarter,
  });
  for (const last of [due, due + quarter, first + 1]) {
    assert.equal(sealStatus({ now: due, started, last }), undefined);
  }
});

const template = await startPostgres();
afterAll(async () => {
  await template.close();
  rmSync(directory, { recursive: true, force: true });
});

const target = {
  channel: "C01234567",
  functionId: "slack::chat::post-message" as const,
  owner: "Operations",
  signInUrl: "https://example.org/sign-in",
  runbookUrl: "https://example.org/check",
  providers: ["example"],
};

const start = (token: Generation, mode: string, since: number) =>
  Effect.gen(function* publish() {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO pool_watch.pool_sampling_mode VALUES
      (${pool},${token.owner},${token.generation},${mode},${since})`;
  });

const fixture = async (mode: string) => {
  const db = await template.clone();
  onTestFinished(async () => {
    await db.close();
  });
  const client = pgliteClient(db);
  const run = async <A, E>(effect: Effect.Effect<A, E, SqlClient.SqlClient>) =>
    await Effect.runPromise(effect.pipe(Effect.provide(client)));
  const { token, end } = await run(
    Effect.gen(function* prepare() {
      yield* createLeaseTable;
      yield* initializeHistory;
      yield* ledger;
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE SCHEMA pool_watch`;
      yield* sql`CREATE TABLE pool_watch.pool_sampling_mode (
      pool text, owner text, generation bigint, mode text, since_ms bigint)`;
      const current = yield* acquire(pool, randomUUID(), 120_000);
      yield* setup({ ...task(current), delivery: target });
      const [row] = yield* sql<{ now: number }>`SELECT
      floor(extract(epoch FROM clock_timestamp()) * 1000)::float8 AS now`;
      assert.ok(row);
      const close = boundary(row.now);
      yield* start(current, mode, close - 10 * quarter);
      return { token: current, end: close };
    })
  );
  const check = (i: number, current = token) =>
    tick(
      {
        ...task(current),
        inventory: undefined,
        delivery: target,
        readPlan: () =>
          Effect.succeed({
            projection: { asOf: null, enrolled: null, stages: [] },
            breaches: new Set<string>(),
            overBudget: false,
          }),
      },
      fire(i)
    );
  return { run, token, end, check };
};

const idleSeal = (bucket: number) =>
  SqlClient.SqlClient.use(
    (sql) =>
      sql`INSERT INTO ledger_intervals VALUES (${bucket}, ${JSON.stringify({
        bucket,
        poolSafe: false,
        teams: [],
        cells: [],
        segments: true,
        witnessVersion: 1,
      })}::jsonb, '[]')`
  );

const notices = Effect.gen(function* readQueue() {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ payload: string }>`SELECT payload FROM watch_outbox
    WHERE kind <> 'digest' ORDER BY created_at`;
  return rows.map(({ payload }) =>
    Schema.decodeUnknownSync(Schema.fromJsonString(Notice), {
      onExcessProperty: "error",
    })(payload)
  );
});

test("a serving pool warns once and only a seal gives recovery credit", async () => {
  const { run, token, end, check } = await fixture("expected");
  await run(
    Effect.gen(function* verify() {
      const sql = yield* SqlClient.SqlClient;
      const sample = (i: number) =>
        captureMinute(token, i).pipe(Effect.andThen(check(i)));
      yield* idleSeal(end - 8 * quarter);
      const seals = notices.pipe(
        Effect.map((rows) => rows.filter((n) => n.kind === "usage_seals"))
      );
      // A live stream in the first capture, then ordinary regular captures.
      yield* sample(-65);
      yield* check(-65);
      assert.deepEqual(yield* seals, []);
      yield* sample(-64);
      const opened = (yield* openIncidents).filter(
        (row) => row.kind === "usage_seals"
      );
      assert.equal(opened.length, 1);
      assert.equal(opened[0]?.provider, "pool");
      assert.deepEqual(
        pageStatus({ history: [], incidents: opened, now: fire(0) }).incidents,
        []
      );
      const warning = {
        provider: "pool",
        kind: "usage_seals",
        severity: "warning",
        action: "opened",
        since: end - 7 * quarter,
      };
      assert.deepEqual(yield* seals, [warning]);
      yield* sql`UPDATE pool_leases SET expires_at=clock_timestamp()+interval '20 seconds'`;
      for (const i of [-3, -2, -1]) {
        yield* sample(i);
      }
      assert.ok(
        (yield* openIncidents).some((row) => row.kind === "usage_seals")
      );
      yield* sql`UPDATE pool_leases SET expires_at=clock_timestamp()+interval '120 seconds'`;
      yield* sample(0);
      yield* idleSeal(end - quarter);
      yield* sample(1);
      yield* check(1);
      yield* sample(2);
      assert.deepEqual(yield* seals, [warning]);
      yield* sample(3);
      assert.deepEqual(yield* seals, [
        warning,
        { ...warning, action: "recovered", since: null },
      ]);
      assert.ok(
        !(yield* openIncidents).some((row) => row.kind === "usage_seals")
      );
    })
  );
});

test("a database pause, takeover and automatic replacement cannot turn an old gap into a warning", async () => {
  const { run, token, end, check } = await fixture("off");
  await run(
    Effect.gen(function* replace() {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE pool_leases SET expires_at=clock_timestamp()+interval '20 seconds'`;
      yield* check(0);
      yield* check(1);
      assert.deepEqual(yield* notices, []);
      yield* release(token);
      const next = yield* takeOver(token, randomUUID(), 120_000);
      yield* start(next, "off", end);
      yield* check(2, next);
      yield* check(3, next);
      yield* release(next);
      const replacement = yield* acquire(pool, randomUUID(), 120_000);
      yield* start(replacement, "snapshot_only", end);
      yield* check(4, replacement);
      yield* check(5, replacement);
      assert.deepEqual(yield* notices, []);
    })
  );
});

test("idle seals are progress even with quota sampling off", async () => {
  const { run, end, check } = await fixture("off");
  await run(
    Effect.gen(function* idle() {
      yield* check(0);
      yield* check(1);
      assert.equal((yield* notices)[0]?.kind, "usage_seals");
      yield* idleSeal(end - quarter);
      for (const i of [2, 3, 4, 5, 6]) {
        yield* check(i);
      }
      assert.deepEqual(yield* openIncidents, []);
      assert.equal((yield* notices).length, 2);
    })
  );
});
