// Evaluated from workers/pools while no pool runs, like the release's own seed_weeks.mjs: four closed weeks of three
// Claude accounts, written by the pool's own code. PROOF_SEED names the week's use, PROOF_STEP is all or readings.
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
  slots,
  week,
} from "../../examples/pool-runtime/managed/tests/build/short_weeks.mjs";
import { history } from "../access/src/enrollment.ts";
import { stored } from "../access/src/store.ts";
import { bucketTime } from "../ledger/src/contracts.ts";
import { record, seal } from "../ledger/src/ingest.ts";
import { capture } from "../watch/src/collector.ts";
import { address, databaseAddress } from "./src/setup/address.ts";

const { PROOF_INPUTS: inputs, PROOF_SEED: seed, PROOF_STEP: step } = process.env;
assert.ok(["short", "large"].includes(seed));
const end = Number(process.env.PROOF_CUTOFF);
const start = end - 4 * week;
const loads = debits(start);
assert.equal(loads.size, 1440);
const run = (url, work) =>
  Effect.runPromise(
    work.pipe(Effect.provide(PgClient.layer({ url, maxConnections: 1 })))
  );

// Access stamps its people with the database's own time. Move the complete verified sequence together.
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
  for (const [at, { model }] of loads) {
    const turn = {
      bucket: bucketTime(at),
      team: "proof",
      provider: "claude",
      model,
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
    const { duplicate } = yield* record({ deliveryId: randomUUID(), turn });
    assert.equal(duplicate, false);
  }
  for (let bucket = start; bucket < end; bucket += quarter) {
    const { duplicate } = yield* seal({ bucket, poolSafe: false, teams: [] });
    assert.equal(duplicate, false);
  }
});

const scheduled = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const clock = yield* Clock.Clock;
  for (const { at, answered, routes } of observations(start, loads, seed)) {
    const capabilities = slots.map((account) => ({
      provider: "claude",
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
      routes.map((route) => ({ ...route, aliases: [] })),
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

if (step === "all") {
  const access = JSON.parse(readFileSync(join(inputs, "access.json"), "utf8"));
  await run(
    databaseAddress(access.databaseUrl),
    SqlClient.SqlClient.use((sql) => sql.withTransaction(enrollment))
  );
  console.log("ENROLLED");
  await run(address(join(inputs, "writer.dsn")), usage);
  console.log("SEALED");
}
await run(
  address(join(inputs, "sampler.dsn")),
  SqlClient.SqlClient.use((sql) => sql.withTransaction(scheduled))
);
console.log("CAPTURED");
