// Four closed weeks for the pilot's size, through the pool's own code while no pool runs. Evaluated from workers/pools.
// PROOF_STEP is people, usage, or the number of the week whose readings this process writes. PROOF_SEED names the weeks.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { PgClient } from "@effect/sql-pg";
import { Clock, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import {
  accounts,
  limits,
  quarter,
  week,
  weeksOf,
} from "../../examples/pool-runtime/managed/tests/build/pool14.mjs";
import { history } from "../access/src/enrollment.ts";
import { stored } from "../access/src/store.ts";
import { bucketTime } from "../ledger/src/contracts.ts";
import { record, seal } from "../ledger/src/ingest.ts";
import { capture } from "../watch/src/collector.ts";
import { address, databaseAddress } from "./src/setup/address.ts";

const step = process.env.PROOF_STEP;
const end = Number(process.env.PROOF_CUTOFF);
const start = end - 4 * week;
const inputs = process.env.PROOF_INPUTS;
const seed = process.env.PROOF_SEED;
const weeks = weeksOf(seed, start);
assert.equal(limits, 68);
// By hand: 24 working days, twelve requests a day on each Claude account, five a day for ChatGPT, never two in a minute.
assert.deepEqual(weeks.counts, {
  claude: 24 * 12 * (seed === "unused" ? 9 : 10),
  codex: 24 * 5,
});
assert.equal(weeks.loads.size, weeks.counts.claude + weeks.counts.codex);
const run = (url, work) =>
  Effect.runPromise(
    work.pipe(Effect.provide(PgClient.layer({ url, maxConnections: 1 })))
  );

// Access stamps its people with the database's own time. Move the complete verified sequence together.
const people = Effect.gen(function* () {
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
  for (const [at, { provider, model }] of weeks.loads) {
    const turn = {
      bucket: bucketTime(at),
      team: "proof",
      provider,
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

const readings = Effect.gen(function* () {
  const clock = yield* Clock.Clock;
  for (const { at, routes } of weeks.observations()) {
    if (Math.floor((at - start) / week) !== Number(step)) {
      continue;
    }
    const capabilities = accounts.map((slot) => ({
      ...slot,
      status: "connected",
      observedAt: routes.find(({ account }) => account === slot.account)
        .observedAt,
    }));
    // Only the collector sees historical time.
    const then = Object.create(clock, {
      currentTimeMillis: { value: Effect.succeed(at) },
      currentTimeMillisUnsafe: { value: () => at },
    });
    const booked = weeks.bookingsAt(at);
    // The Gateway keeps the time until which it leaves an account alone.
    const waits = weeks.waitingAt(at).map(({ account, until }) => ({
      account,
      count: 0,
      provider: account.split("-")[0],
      retryAt: until,
    }));
    assert.ok(
      waits.every((w) => booked.streams.every((s) => s.account !== w.account))
    );
    yield* capture(
      routes,
      { ...booked, streams: [...booked.streams, ...waits] },
      capabilities,
      "regular",
      undefined,
      undefined,
      weeks.isCurrent
    ).pipe(Effect.provideService(Clock.Clock, then));
  }
});

const together = (work) =>
  SqlClient.SqlClient.use((sql) => sql.withTransaction(work));
if (step === "people") {
  const { databaseUrl } = JSON.parse(
    readFileSync(join(inputs, "access.json"), "utf8")
  );
  await run(databaseAddress(databaseUrl), together(people));
} else if (step === "usage") {
  await run(address(join(inputs, "writer.dsn")), usage);
} else {
  await run(address(join(inputs, "sampler.dsn")), together(readings));
}
console.log(`SEEDED ${step}`);
