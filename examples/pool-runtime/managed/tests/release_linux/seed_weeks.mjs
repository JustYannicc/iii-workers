// Evaluated from workers/pools, like reading.mjs. The packaged predecessor
// has stopped and the candidate has not taken the lease yet.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { PgClient } from "@effect/sql-pg";
import { Clock, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import {
  bookings,
  current,
  debits,
  observations,
  quarter,
  week,
} from "../../examples/pool-runtime/managed/tests/release_linux/weeks.mjs";
import { history } from "../access/src/enrollment.ts";
import { stored } from "../access/src/store.ts";
import { bucketTime } from "../ledger/src/contracts.ts";
import { record, seal } from "../ledger/src/ingest.ts";
import { capture } from "../watch/src/collector.ts";
import { address, databaseAddress } from "./src/setup/address.ts";

const end = Number(process.env.PROOF_CUTOFF);
const start = end - 4 * week;
const inputs = process.env.PROOF_INPUTS;
const loads = debits(start);
assert.equal(loads.size, 48);
const run = (url, work) =>
  Effect.runPromise(
    work.pipe(Effect.provide(PgClient.layer({ url, maxConnections: 1 })))
  );

// Access timestamps SCIM changes using PostgreSQL wall time. Move the
// complete verified sequence together, preserving every count and interval.
const enrollment = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const [row] =
    yield* sql`SELECT document FROM access_directory WHERE singleton FOR UPDATE`;
  const directory = Schema.decodeUnknownSync(Schema.fromJsonString(stored))(
    row.document
  );
  assert.equal(directory.enrollmentDigest, yield* history);
  const [last] =
    yield* sql`SELECT at_ms::float8 AS at, enrolled FROM access_enrollment ORDER BY at_ms DESC LIMIT 1`;
  assert.equal(last.enrolled, 3);
  assert.ok(last.at > end);
  yield* sql`UPDATE access_enrollment SET at_ms=at_ms-${last.at - start}::bigint`;
  const document = JSON.stringify({
    ...directory,
    enrollmentDigest: yield* history,
  });
  yield* sql`UPDATE access_directory SET document=${document} WHERE singleton`;
  const [status] = yield* sql`SELECT verified, cutoff FROM enrollment_status`;
  assert.ok(status.verified && status.cutoff === null);
});

const usage = Effect.gen(function* () {
  for (const at of loads.keys()) {
    const turn = {
      bucket: bucketTime(at),
      team: "proof",
      provider: "codex",
      model: "gpt-5",
      status: "ok",
      input: 3,
      output: 2,
      cacheRead: 0,
      cacheWrite: 0,
      final: true,
      latencyMs: 100,
      waitMs: 0,
      generationMs: 100,
      peakStreams: 1,
      actualUsd: null,
    };
    assert.equal(
      (yield* record({ deliveryId: randomUUID(), turn })).duplicate,
      false
    );
  }
  for (let bucket = start; bucket < end; bucket += quarter) {
    // No claim that these aggregate turns establish individual witnesses.
    assert.equal(
      (yield* seal({ bucket, poolSafe: false, teams: [] })).duplicate,
      false
    );
  }
});

const scheduled = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const clock = yield* Clock.Clock;
  for (const { at, answered, routes } of observations(start, loads)) {
    const capabilities = routes.map(({ provider, account }) => ({
      provider,
      account,
      status: "connected",
      observedAt: answered,
    }));
    // Only the collector sees historical time. Ledger checks the database clock.
    const readingClock = Object.create(clock, {
      currentTimeMillis: { value: Effect.succeed(at) },
      currentTimeMillisUnsafe: { value: () => at },
    });
    yield* capture(
      routes,
      bookings(at, loads),
      capabilities,
      "regular",
      undefined,
      answered,
      current
    ).pipe(Effect.provideService(Clock.Clock, readingClock));
  }
  const [row] = yield* sql`SELECT count(*)::int AS readings FROM watch_readings
    WHERE at_ms >= ${start} AND at_ms < ${end}`;
  assert.equal(row.readings, 40_320);
});

const access = JSON.parse(readFileSync(join(inputs, "access.json"), "utf8"));
await run(
  databaseAddress(access.databaseUrl),
  SqlClient.SqlClient.use((sql) => sql.withTransaction(enrollment))
);
console.log("ENROLLED");
await run(address(join(inputs, "writer.dsn")), usage);
console.log("SEALED");
await run(
  address(join(inputs, "sampler.dsn")),
  SqlClient.SqlClient.use((sql) => sql.withTransaction(scheduled))
);
console.log("CAPTURED");
