// Against a fresh, disposable database on a random loopback port only.
// Proves that the hourly read's in-process digest of each stored interval
// equals the digest pool-restore's telemetry projection computes in
// PostgreSQL, and that a changed row is refused.
import "iii-effect/private";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { readFileSync } from "node:fs";

import { PgClient } from "@effect/sql-pg";
import { Effect, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { telemetryMessage, telemetryScope } from "pool-restore/telemetry";
import type { Telemetry } from "pool-restore/telemetry";

import { quarter } from "../src/contracts.ts";
import type { Turn } from "../src/contracts.ts";
import { runHourlyRead } from "../src/hourly-driver.ts";
import { day, initialize, record, retentionTime, seal } from "../src/ingest.ts";
import { savePrices } from "../src/maintenance.ts";
import { snapshot } from "../src/prices.ts";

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
assert.equal(process.env.LEDGER_ZONE ?? "UTC", "UTC");
const pg = PgClient.layer({
  database: "postgres",
  host: "127.0.0.1",
  port,
  username: "postgres",
  password: Redacted.make(password),
});
const note = (line: string) => {
  process.stdout.write(`PASS ${line}\n`);
};
const sha = (text: string) =>
  createHash("sha256").update(text, "utf-8").digest("hex");

// The projection pool-restore signs, with this database's public schema.
const projection = readFileSync(
  new URL(
    "../../../packages/pool-restore/examples/telemetry.sql",
    import.meta.url
  ),
  "utf-8"
)
  .split("SET LOCAL row_security = off;\n")[1]
  ?.split(";\nCOMMIT;")[0]
  ?.replaceAll(/:"(?:gateway|usage)_schema"/gu, '"public"');
assert.ok(projection !== undefined && projection.length > 0);
const gatewayOutbox = `CREATE TABLE IF NOT EXISTS gateway_outbox (
  delivery uuid PRIMARY KEY, bucket bigint NOT NULL, turn jsonb NOT NULL,
  ready boolean NOT NULL DEFAULT false)`;

const project = Effect.gen(function* projectTelemetry() {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(
    Effect.gen(function* readOnly() {
      yield* sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY`;
      yield* sql`SET LOCAL search_path = pg_catalog`;
      yield* sql`SET LOCAL row_security = off`;
      const [row] = yield* sql.unsafe<{
        jsonb_build_object: { readOnly: boolean; telemetry: Telemetry };
      }>(projection);
      assert.equal(row?.jsonb_build_object.readOnly, true);
      return row?.jsonb_build_object.telemetry;
    })
  );
});

// The text the hourly read hashes, under the session settings given.
const storedText = (from: number, to: number, settings: readonly string[]) =>
  Effect.gen(function* readText() {
    const sql = yield* SqlClient.SqlClient;
    return yield* sql.withTransaction(
      Effect.gen(function* inSession() {
        for (const setting of settings) {
          yield* sql.unsafe(`SET LOCAL ${setting}`);
        }
        return yield* sql<{ bucket: number; body: string }>`SELECT
          bucket::float8 AS bucket, to_jsonb(i)::text AS body
          FROM ledger_intervals AS i WHERE bucket>=${from} AND bucket<${to}
          ORDER BY bucket`;
      })
    );
  });

const attempt = (bucket: number, changes: Partial<Turn>): Turn => ({
  bucket,
  team: "one",
  provider: "example",
  model: "small",
  input: 1_234_567,
  output: 89,
  cacheRead: 7,
  cacheWrite: 3,
  actualUsd: null,
  latencyMs: 100,
  generationMs: 500,
  waitMs: null,
  peakStreams: 2,
  status: "ok",
  final: true,
  ...changes,
});

const program = Effect.gen(function* proveDigests() {
  const sql = yield* SqlClient.SqlClient;
  assert.deepEqual(
    yield* sql`SELECT tablename FROM pg_tables WHERE schemaname='public'`,
    []
  );
  yield* initialize;
  yield* sql.unsafe(gatewayOutbox);
  // The two complete UTC days before today, as the hourly read takes them.
  const end = Math.floor((yield* retentionTime) / day) * day;
  const start = end - 2 * day;

  // Fractional rates make the stored estimates fractional, as real ones are.
  yield* savePrices({
    retrieved: start - day,
    ...snapshot(
      JSON.stringify({
        example: {
          id: "example",
          models: {
            small: {
              id: "small",
              cost: {
                input: 1.25,
                output: 10,
                cache_read: 0.125,
                cache_write: 1.5625,
              },
            },
          },
        },
      })
    ),
  });
  yield* record({ deliveryId: randomUUID(), turn: attempt(start, {}) });
  yield* record({
    deliveryId: randomUUID(),
    turn: attempt(start, {
      actualUsd: 0.000123,
      status: "throttled",
      final: false,
    }),
  });
  yield* record({
    deliveryId: randomUUID(),
    turn: attempt(start + 5 * quarter, {
      input: 3,
      output: 1,
      cacheRead: 0,
      cacheWrite: 0,
    }),
  });
  for (let at = start; at < end; at += quarter) {
    yield* seal({ bucket: at, poolSafe: false, teams: [] });
  }

  // The projection's digests, computed in PostgreSQL.
  const signed = yield* project;
  assert.ok(signed !== undefined);
  const projected = new Map(signed.seals.map((s) => [s.bucket, s.digest]));
  assert.equal(projected.size, 192);

  // The read's digests, computed in Node from the text it decodes.
  const rows = yield* storedText(start, end, []);
  assert.equal(rows.length, 192);
  for (const { bucket, body } of rows) {
    assert.equal(sha(body), projected.get(bucket), `bucket ${bucket}`);
  }
  const active = rows[0]?.body ?? "";
  assert.match(active, /"estimatedUsd": \d+\.\d{6,}/u);
  assert.match(active, /"actualUsd": null/u);
  assert.match(active, /"certificate": \{/u);
  note("in-process digests equal the projection's for all 192 intervals");

  // Session settings that change how other types print must not change this text.
  const hostile = yield* storedText(start, end, [
    "TimeZone = 'Pacific/Chatham'",
    "DateStyle = 'SQL, DMY'",
    "extra_float_digits = -15",
    "IntervalStyle = 'iso_8601'",
  ]);
  assert.deepEqual(
    hostile.map(({ body }) => sha(body)),
    rows.map(({ body }) => sha(body))
  );
  note(
    "the digests do not depend on session time zone, date style or float digits"
  );

  // Sign the projection, as the issuer would, and read through the real driver.
  const issuer = generateKeyPairSync("ed25519");
  const pool = "example";
  const coverage = { pool, firstBucket: start, intervalDays: 181 };
  const cutoff = {
    scope: telemetryScope(pool),
    cutoffId: "b".repeat(64),
    fencedAtMs: end,
    capturedAtMs: end + 10,
  };
  const message = telemetryMessage(cutoff, coverage, signed);
  const trusted = {
    trust: {
      domain: "telemetry" as const,
      scope: cutoff.scope,
      cutoffId: cutoff.cutoffId,
      maxAgeMs: 2 * day,
      publicKey: issuer.publicKey
        .export({ type: "spki", format: "der" })
        .toString("hex"),
    },
    evidence: {
      message,
      signature: sign(null, Buffer.from(message), issuer.privateKey).toString(
        "hex"
      ),
    },
    coverage,
  };
  const first = yield* runHourlyRead(pg, trusted);
  assert.equal(first.hours.length, 48);
  assert.ok(first.hours.every((h) => h.usage !== null));
  assert.equal(first.hours[0]?.usage?.input, 2 * 1_234_567);
  assert.equal(first.hours[1]?.usage?.input, 3);
  note("the signed projection admits every hour through the real driver");

  // Change one stored row: its digest no longer matches and its hour is refused.
  yield* sql`UPDATE ledger_intervals
    SET cells = jsonb_set(cells, '{0,summary,output}', '90'::jsonb)
    WHERE bucket = ${start}`;
  const [changed] = yield* storedText(start, start + quarter, []);
  assert.ok(changed !== undefined);
  assert.notEqual(sha(changed.body), projected.get(start));
  const reprojected = yield* project;
  assert.notEqual(
    reprojected?.seals.find((s) => s.bucket === start)?.digest,
    projected.get(start)
  );
  const after = yield* runHourlyRead(pg, trusted);
  assert.deepEqual(
    after.hours.flatMap((h, i) => (h.usage === null ? [i] : [])),
    [0]
  );
  note("a changed row has a different digest and its hour is refused");
});

await Effect.runPromise(program.pipe(Effect.provide(pg)));
