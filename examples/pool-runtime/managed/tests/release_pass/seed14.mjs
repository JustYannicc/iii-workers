// Four closed weeks for the pilot's size, through the pool's own code while no pool runs. Evaluated from workers/pools.
// PROOF_STEP is people, usage, or the number of the week whose readings this process writes.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { PgClient } from "@effect/sql-pg";
import { Clock, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import {
  accounts,
  codexBookings,
  codexDebits,
  current,
  debits,
  limits,
  lostAccount,
  observations,
  quarter,
  week,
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
const lost = process.env.PROOF_AWAY === "1" ? lostAccount(start) : undefined;
const loads = debits(start, lost);
assert.equal(limits, 68);
const codexLoads = codexDebits(start);
assert.equal(loads.size, 2880);
assert.equal(codexLoads.size, 120);
assert.ok([...codexLoads.keys()].every((at) => !loads.has(at)));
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
  for (const [at, { provider, model }] of [...loads, ...codexLoads].toSorted(
    ([a], [b]) => a - b
  )) {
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
  for (const { at, routes } of observations(start, loads, lost)) {
    if (Math.floor((at - start) / week) !== Number(step)) {
      continue;
    }
    const capabilities = accounts.map((slot) => ({
      ...slot,
      status: routes.some(
        ({ account, connected }) => account === slot.account && !connected
      )
        ? "disconnected"
        : "connected",
      observedAt: routes.find(({ account }) => account === slot.account)
        .observedAt,
    }));
    // Only the collector sees historical time.
    const then = Object.create(clock, {
      currentTimeMillis: { value: Effect.succeed(at) },
      currentTimeMillisUnsafe: { value: () => at },
    });
    yield* capture(
      routes,
      codexBookings(at, codexLoads),
      capabilities,
      "regular",
      undefined,
      undefined,
      current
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
