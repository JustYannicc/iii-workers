import { Schema } from "effect";
import { Seal as SealSchema, quarter } from "ledger/contracts";

// Graceful shutdown owns the last pass over closed usage quarters. The SQL
// clock shim is limited to Ledger's exact retentionTime query. Every lease and
// audit timestamp still uses PostgreSQL's real clock.
import type { Run } from "./context.ts";
import { query } from "./pg.ts";
import { sleep } from "./processes.ts";

const installClock = async (run: Run) => {
  await query(run.db, "CREATE SCHEMA fixture");
  await query(
    run.db,
    "CREATE TABLE fixture.acceptance_clock (millis bigint NOT NULL)"
  );
  await query(
    run.db,
    `CREATE TABLE fixture.acceptance_clock_reads (
      millis bigint NOT NULL,
      sampled_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp())`
  );
  await query(
    run.db,
    `CREATE FUNCTION fixture.clock_timestamp() RETURNS timestamptz
     LANGUAGE plpgsql AS $clock$
     DECLARE
       statement text := current_query();
       value timestamptz;
     BEGIN
       IF position('floor(extract(epoch FROM clock_timestamp()) * 1000)' IN statement) > 0 THEN
         SELECT to_timestamp(millis::double precision / 1000) INTO value
           FROM fixture.acceptance_clock LIMIT 1;
         INSERT INTO fixture.acceptance_clock_reads(millis)
           VALUES (floor(extract(epoch FROM value) * 1000)::bigint);
         RETURN value;
       END IF;
       RETURN pg_catalog.clock_timestamp();
     END
     $clock$`
  );
  const now = Date.now();
  const firstDatabaseTime = now - 4 * quarter;
  await query(run.db, "INSERT INTO fixture.acceptance_clock VALUES ($1)", [
    firstDatabaseTime,
  ]);
  await query(
    run.db,
    "ALTER DATABASE pools SET search_path TO public, fixture, pg_catalog"
  );
  return {
    target: Math.floor(firstDatabaseTime / quarter) * quarter + quarter,
    initial: firstDatabaseTime,
    restore: async (at: number) => {
      await query(run.db, "UPDATE fixture.acceptance_clock SET millis=$1", [
        at,
      ]);
    },
  };
};

export const drainDrill = async (run: Run) => {
  const clock = await installClock(run);
  const a = await run.launch("drain-a");
  await run.ready(a);
  const startupReads = await query<{ millis: number }>(
    run.db,
    "SELECT millis::float8 FROM fixture.acceptance_clock_reads ORDER BY sampled_at"
  );
  run.check(
    "drain: the live worker read the run-scoped SQL clock",
    startupReads.some((sample) => sample.millis === clock.initial),
    startupReads
  );
  const before = await query<{ bucket: number }>(
    run.db,
    "SELECT bucket::float8 FROM ledger_intervals"
  );
  run.check(
    "drain: the closed idle quarter has no seal before shutdown",
    before.length === 0,
    { bucket: clock.target, priorSeals: before.length }
  );

  const now = Date.now();
  const bucket = Math.floor(now / quarter) * quarter;
  if (now - bucket < 1200) {
    await sleep(bucket + 1200 - now);
  }
  // One ordinary maintenance tick seals at most one interval. Expose three
  // together and require all seals in less than the interval between ticks.
  const restoredAt = Date.now();
  const current = Math.floor(restoredAt / quarter) * quarter;
  const started = performance.now();
  await clock.restore(restoredAt);
  const stopped = await a.process.stop();
  const elapsed = performance.now() - started;
  const sealed = await query<{
    bucket: number;
    certificate: Schema.JsonObject;
  }>(
    run.db,
    "SELECT bucket::float8, certificate FROM ledger_intervals ORDER BY bucket"
  );
  const certificates = sealed.map((row) =>
    Schema.decodeUnknownSync(SealSchema)(row.certificate)
  );
  const valid = certificates.every(
    (certificate, index) =>
      certificate.bucket === clock.target + index * quarter &&
      sealed[index]?.bucket === certificate.bucket &&
      certificate.witnessVersion === 1 &&
      !certificate.poolSafe &&
      certificate.segments === true &&
      certificate.teams.length === 0 &&
      certificate.cells?.length === 0
  );
  const sealReads = await query<{ millis: number }>(
    run.db,
    "SELECT millis::float8 FROM fixture.acceptance_clock_reads ORDER BY sampled_at"
  );
  const restoredRead = sealReads.some(
    (sample) => sample.millis >= clock.target + quarter
  );
  run.check(
    "drain: shutdown seals every closed quarter before a second ordinary tick",
    stopped.code === 0 &&
      elapsed < 1000 &&
      sealed.length >= 3 &&
      sealed.length === (current - clock.target) / quarter &&
      valid &&
      restoredRead,
    { stopped, certificates, elapsed, restoredRead }
  );

  const b = await run.launch("drain-b");
  await run.ready(b);
  const takeovers = await query<{
    generation: string;
    quarter: number;
  }>(
    run.db,
    "SELECT generation::text, quarter::float8 FROM gateway_usage_takeovers WHERE pool=$1 ORDER BY generation",
    ["proof-pool"]
  );
  run.check(
    "drain: the successor records the takeover under its generation",
    takeovers.length === 1 &&
      takeovers[0]?.generation === "2" &&
      takeovers[0]?.quarter === current,
    takeovers
  );
  run.log(
    `drain closed quarter ${clock.target}; takeover ${JSON.stringify(takeovers)}`
  );
  return {
    sealedQuarters: sealed.map((row) => row.bucket),
    takeover: takeovers,
    stoppedOwner: stopped,
  };
};
