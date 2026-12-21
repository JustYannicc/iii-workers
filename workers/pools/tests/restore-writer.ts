import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { acquire, release } from "iii-effect-adapters/generation";
import type { Generation } from "iii-effect-adapters/generation";

import { usageMaintenance } from "../../gateway/src/team/managed-recovery.ts";
import { openOutbox } from "../../gateway/src/team/outbox.ts";
import { quarter } from "../../ledger/src/contracts.ts";
import { seal } from "../../ledger/src/ingest.ts";
import { layout } from "../src/restore/layout.ts";
import type { prepare } from "./setup-logins.ts";

const stages = [
  "new",
  "startup",
  "same-quarter",
  "sealed",
  "drain",
  "pending",
  "reconciled",
] as const;
type Stage = (typeof stages)[number];

// Only the writer session uses the test clock. The reader uses the real
// PostgreSQL clock and sees no fixture schema, function or connection.
const write = (token: Generation, stage: Stage, open: number) =>
  Effect.gen(function* exerciseWriter() {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE FUNCTION public.clock_timestamp() RETURNS timestamptz
      LANGUAGE sql AS 'SELECT to_timestamp(current_setting(''fixture.millis'')::float8 / 1000)'`;
    yield* sql`SET search_path TO public, pg_catalog`;
    const at = (time: number) =>
      sql`SELECT set_config('fixture.millis',${String(time)},false)`.pipe(
        Effect.andThen(TestClock.setTime(time))
      );
    const initial =
      stage === "startup" || stage === "same-quarter" || stage === "new";
    const first = initial
      ? open + quarter
      : open - (stage === "reconciled" ? 2 : 1) * quarter;
    yield* at(first - quarter);
    if (initial && stage !== "new") {
      yield* seal({ bucket: open - quarter, poolSafe: false, teams: [] });
    }
    const writer = yield* openOutbox(token);
    assert.ok(writer.restartTracking);
    if (!initial) {
      yield* at(first + quarter);
      if (stage === "drain") {
        // At the boundary the gateway may lead PostgreSQL by one second.
        yield* TestClock.setTime(open + 1000);
        yield* writer.beginDrain;
        yield* usageMaintenance(writer).drain;
        yield* writer.confirmSettled;
      } else {
        assert.equal(yield* writer.certify, true);
      }
    }
    yield* release(token);
    if (
      stage === "same-quarter" ||
      stage === "pending" ||
      stage === "reconciled"
    ) {
      const next = yield* acquire(token.pool, randomUUID(), 4 * quarter);
      const replacement = yield* openOutbox(next);
      if (stage === "reconciled") {
        yield* at(open);
        yield* replacement.certify;
      }
      const ranges = yield* sql`SELECT r.finalized_at IS NOT NULL AS settled
        FROM gateway_usage_ranges r JOIN ledger_usage_losses l USING (generation,opening)
        WHERE opening AND r.first_bucket=l.bucket AND r.through_bucket=l.bucket`;
      assert.deepEqual(
        ranges,
        stage === "same-quarter" ? [] : [{ settled: stage === "reconciled" }]
      );
      yield* release(next);
    }
    yield* sql`DROP FUNCTION public.clock_timestamp()`;
    return first;
  }).pipe(Effect.provide(TestClock.layer()));

interface Drill {
  db: Awaited<ReturnType<typeof prepare>>;
  token: Generation;
  admin: (sql: string) => Promise<readonly object[]>;
  query: (database: string, sql: string) => Promise<readonly object[]>;
  grants: string;
  enable: string;
  run: (command: string, database: string, reason?: string) => void;
  policy: (first: number, restart: number) => void;
  clear: () => void;
  fence: number;
}

// Apply the actual registry expressions to variations of the writer's
// pending opening. Its paired row stays in place for both directions.
const boundaries = async ({ query }: Drill, open: number) => {
  const ranges = layout.get("public.gateway_usage_ranges");
  const losses = layout.get("public.ledger_usage_losses");
  const progress = layout.get("public.gateway_usage_progress");
  assert.ok(ranges && losses && progress);
  const slot = `${open}::bigint`;
  const before = `${open - quarter}::bigint`;
  const after = `${open + quarter}::bigint`;
  const far = `${open + 2 * quarter}::bigint`;
  const matches = async (expression: string, rows: string) => {
    assert.deepEqual(
      await query(
        "scenario",
        `SELECT count(*)::int AS failures
      FROM (${rows}) t WHERE ((${expression}) <= ${slot}) IS DISTINCT FROM ok`
      ),
      [{ failures: 0 }]
    );
  };
  await matches(
    progress.observed,
    `SELECT * FROM (VALUES
    (${slot},${slot},true), (${after},${after},true), (${slot},${after},true),
    (${far},${far},false), (${slot},${far},false)) p(first_bucket,next_bucket,ok)`
  );
  await matches(
    ranges.observed,
    `SELECT generation, samples.* FROM gateway_usage_ranges
    CROSS JOIN (VALUES
      (${slot},${slot},true,NULL,true), (${slot},${slot},false,NULL,false),
      (${before},${slot},true,NULL,false), (${after},${after},true,NULL,false),
      (${slot},${slot},true,${slot},false), (${slot},${slot},true,${after},false),
      (${before},${before},false,${slot},true), (${before},${before},false,${slot}-1,false),
      (${before},${before},false,${slot}+1,false)
    ) samples(first_bucket,through_bucket,opening,finalized_at,ok)`
  );
  await matches(
    losses.observed,
    `SELECT generation, samples.* FROM ledger_usage_losses
    CROSS JOIN (VALUES (${slot},true,true), (${slot},false,false),
      (${before},false,true), (${after},true,false)) samples(bucket,opening,ok)`
  );
};

const exercise = async (drill: Drill, stage: Stage) => {
  const { admin, query, db, token, run, fence } = drill;
  const open = Math.floor(fence / quarter) * quarter;
  await using cleanup = new AsyncDisposableStack();
  await admin("CREATE DATABASE scenario TEMPLATE managed OWNER pool_owner");
  cleanup.defer(async () => {
    await admin("DROP DATABASE scenario WITH (FORCE)");
  });
  await admin("REVOKE ALL ON DATABASE scenario FROM PUBLIC");
  await admin("GRANT CONNECT ON DATABASE scenario TO pool_writer");
  const first = await db.run(
    "pool_writer",
    write(token, stage, open),
    "scenario"
  );
  await query("scenario", drill.grants);
  await admin(drill.enable);
  cleanup.defer(async () => {
    await admin("ALTER ROLE pool_restore NOLOGIN");
  });
  drill.policy(
    stage === "startup" || stage === "same-quarter" ? open - quarter : first,
    first
  );
  console.log("writer", stage);
  if (stage === "new") {
    run("capture", "scenario", "coverage_gap");
    return;
  }
  if (stage === "pending") {
    // The tripwire accepts the opening slot. The verifier still holds
    // pending losses. The preceding drain capture cannot cover a takeover.
    run("capture", "scenario", "pending_opening_loss");
    run("check", "scenario", "state_mismatch");
    await boundaries(drill, open);
    await query("scenario", "DELETE FROM ledger_intervals");
    run("capture", "scenario", "invalid_snapshot");
    // The cutoff check runs before comparison for an unpaired open quarter.
    await query("scenario", "DELETE FROM ledger_usage_losses");
    run("capture", "scenario", "after_cutoff");
    return;
  }
  drill.clear();
  run("capture", "scenario");
  await admin("CREATE DATABASE restored TEMPLATE scenario OWNER pool_owner");
  cleanup.defer(async () => {
    await admin("DROP DATABASE restored WITH (FORCE)");
  });
  await admin("REVOKE ALL ON DATABASE restored FROM PUBLIC");
  await admin("GRANT CONNECT ON DATABASE restored TO pool_restore");
  run("check", "restored");
  await query(
    "restored",
    `UPDATE gateway_usage_progress SET next_bucket=${open + 2 * quarter}`
  );
  run("check", "restored", "after_cutoff");
};

export const writerStates = async (drill: Drill) => {
  await Effect.runPromise(
    Effect.forEach(
      stages,
      (stage) =>
        Effect.promise(async () => {
          await exercise(drill, stage);
        }),
      { concurrency: 1, discard: true }
    )
  );
  drill.clear();
};
