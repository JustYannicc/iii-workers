// Run only against an empty, disposable loopback PostgreSQL cluster.
import "iii-effect/private";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { PgClient } from "@effect/sql-pg";
import { Effect, Layer, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { call, serve, testLayer } from "iii-effect";

import { toolsReport } from "../src/contracts.ts";
import { day, initialize, recordToolWeek } from "../src/ingest.ts";
import { sweep } from "../src/maintenance.ts";
import { toolsReportLive } from "../src/tool-report.ts";

const port = Number(process.env.LEDGER_TEST_PORT);
const password = process.env.LEDGER_TEST_PASSWORD;
assert.ok(
  Number.isInteger(port) &&
    port > 1024 &&
    port !== 5432 &&
    port <= 65_535 &&
    password !== undefined &&
    password.length > 0
);
const connection = (role: string) =>
  PgClient.layer({
    host: "127.0.0.1",
    port,
    username: "postgres",
    database: "postgres",
    password: Redacted.make(password),
    startupParameters: {
      role,
      search_path: "public, fixture, pg_catalog",
      statement_timeout: "10000",
    },
  });
const writer = connection("tool_writer");
const reader = connection("tool_reader");
const read = call(toolsReport, {}).pipe(
  Effect.provide(
    serve(toolsReportLive(reader)).pipe(
      Layer.provideMerge(testLayer({ caller: { worker: "gateway" } }))
    )
  ),
  Effect.map((report) => JSON.stringify(report))
);
const week = "2026-03-23";
const monday = Date.parse("2026-03-30T00:00:00Z");
const body = (count: number) => ({
  week,
  count,
  failures: null,
  recognized: count,
  actions: [{ connector: "jira", action: "get_issue", count, failures: null }],
});
const release = (count: number) => ({
  week,
  payload: JSON.stringify(body(count)),
});
const write = (input: ReturnType<typeof release>) =>
  recordToolWeek(input).pipe(Effect.provide(writer));
const stored = (count: number) => write(release(count));
const note = (line: string) => {
  process.stdout.write(`PASS ${line}\n`);
};

const run = Effect.gen(function* proveToolWeeks() {
  const sql = yield* SqlClient.SqlClient;
  assert.deepEqual(
    yield* sql`SELECT tablename FROM pg_tables WHERE schemaname='public'`,
    []
  );
  yield* initialize;
  yield* sql`CREATE SCHEMA fixture`;
  yield* sql`CREATE TABLE fixture.instant (millis bigint)`;
  yield* sql`INSERT INTO fixture.instant VALUES (${monday + day - 1})`;
  yield* sql`CREATE FUNCTION fixture.clock_timestamp() RETURNS timestamptz LANGUAGE sql
    AS 'SELECT to_timestamp(millis / 1000.0) FROM fixture.instant'`;
  yield* sql`CREATE ROLE tool_writer`;
  yield* sql`CREATE ROLE tool_reader`;
  yield* sql`CREATE ROLE ordinary_gateway`;
  yield* sql`CREATE ROLE tool_maintenance`;
  yield* sql`GRANT USAGE ON SCHEMA fixture TO tool_writer, tool_reader`;
  yield* sql`GRANT SELECT ON fixture.instant TO tool_writer, tool_reader`;
  const grants = readFileSync(
    new URL("../tool-week-grants.sql", import.meta.url),
    "utf-8"
  )
    .replaceAll(':"writer"', "tool_writer")
    .replaceAll(':"reader"', "tool_reader")
    .replaceAll(':"gateway"', "ordinary_gateway")
    .replaceAll(':"maintenance"', "tool_maintenance");
  yield* sql.withTransaction(
    Effect.forEach(grants.split(";").slice(1, -2), (statement) =>
      sql.unsafe(statement)
    )
  );
  for (const [role, expected] of [
    ["tool_writer", ["INSERT", "SELECT"]],
    ["tool_reader", ["SELECT"]],
    ["ordinary_gateway", []],
    ["tool_maintenance", ["DELETE", "SELECT"]],
  ] as const) {
    const grantsForRole = yield* sql<{ permission: string }>`SELECT permission
      FROM unnest(ARRAY['DELETE','INSERT','REFERENCES','SELECT','TRIGGER','TRUNCATE','UPDATE']) permission
      WHERE has_table_privilege(${role},'ledger_tool_weeks',permission) ORDER BY permission`;
    assert.deepEqual(
      grantsForRole.map((row) => row.permission),
      expected
    );
  }
  const identity = SqlClient.SqlClient.use(
    (connectionSql) => connectionSql`SELECT current_user AS actor`
  );
  assert.deepEqual(yield* identity.pipe(Effect.provide(writer)), [
    { actor: "tool_writer" },
  ]);
  assert.deepEqual(yield* identity.pipe(Effect.provide(reader)), [
    { actor: "tool_reader" },
  ]);
  note("writer, report reader, maintenance and ordinary gateway privileges");
  const at = (now: number) => sql`UPDATE fixture.instant SET millis=${now}`;
  const rows = sql`SELECT * FROM ledger_tool_weeks`;
  assert.equal((yield* Effect.flip(stored(17))).reason, "invalid");
  yield* at(monday + day);
  const empty = yield* read;
  for (const extra of ["caller", "sketch", "salt", "upload"]) {
    const payload = JSON.stringify({ ...body(17), [extra]: "marker" });
    assert.equal(
      (yield* Effect.flip(write({ week, payload }))).reason,
      "invalid"
    );
  }
  assert.deepEqual(yield* rows, []);
  const results = yield* Effect.all([stored(17), stored(17)], {
    concurrency: 2,
  });
  assert.equal(results.filter((result) => result.duplicate).length, 1);
  const original = yield* read;
  assert.notEqual(original, empty);
  assert.ok(original.includes(release(17).payload));
  const first = yield* rows;
  assert.deepEqual(first, [
    { ...release(17), recorded_at: BigInt(monday + day) },
  ]);
  yield* at(monday + day + 1);
  assert.equal((yield* Effect.flip(stored(19))).reason, "conflict");
  assert.deepEqual(yield* stored(17), { duplicate: true });
  assert.equal(yield* read, original);
  assert.deepEqual(yield* rows, first);
  note(
    "grace, identical race, byte-identical replay and conflict, exact stored columns"
  );
  yield* at(monday + 181 * day);
  yield* sweep(30);
  assert.deepEqual(yield* rows, first);
  yield* at(monday + 181 * day + 1);
  yield* sweep(366);
  assert.deepEqual(yield* rows, []);
  assert.equal((yield* Effect.flip(stored(17))).reason, "expired");
  note(
    "expiry strictly after week end plus 181 days, independent of interval retention"
  );
});

await Effect.runPromise(run.pipe(Effect.provide(connection("postgres"))));
