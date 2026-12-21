import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { quarter } from "ledger/contracts";
import { initialize, record, seal } from "ledger/ingest";
import { operations, performance, report } from "ledger/queries";
import { test, vi } from "vitest";

import { initializeWriterClaim } from "../../gateway/src/team/usage-progress.ts";
import { initializeUsageStorage } from "../../gateway/src/team/usage-storage.ts";
import { usageAnswer, usageWindow } from "../../ledger/src/period.ts";
import { readUsage } from "../../ledger/src/usage-coverage.ts";
import { buildPlan } from "../src/planning.ts";
import { day, from, provider, start, training } from "./planning-data.ts";
import { pgliteClient, startPostgres } from "./support/pglite.ts";

const end = from;
const lost = end - quarter;
const active = lost - quarter;
const cell = { team: "team", provider, model: "base" };
const enrollment = () =>
  Effect.succeed({
    since: start - 181 * day,
    intervals: [
      { team: cell.team, from: start - 181 * day, to: end, enrolled: 4 },
    ],
  });

const attempt = (bucket: number, input: number) =>
  record({
    deliveryId: randomUUID(),
    turn: {
      ...cell,
      bucket,
      status: "ok",
      input,
      output: 1,
      cacheRead: 0,
      cacheWrite: 0,
      latencyMs: null,
      waitMs: null,
      generationMs: null,
      peakStreams: null,
      final: true,
      actualUsd: null,
    },
  });

const prepare = Effect.gen(function* prepareHistory() {
  const sql = yield* SqlClient.SqlClient;
  yield* TestClock.setTime(end);
  yield* initialize;
  // Pin Ledger's retention clock to the end of the two training weeks.
  yield* sql`SELECT set_config('fixture.millis', ${String(end)}, false)`;
  yield* sql`CREATE FUNCTION public.clock_timestamp() RETURNS timestamptz
    LANGUAGE sql AS $$ SELECT to_timestamp(current_setting('fixture.millis')::float8 / 1000) $$`;
  yield* sql`SET search_path TO public, pg_catalog`;
  // The two 90-day periods include the extra hour in October.
  yield* sql`INSERT INTO ledger_intervals(bucket, certificate, cells)
    SELECT b, jsonb_build_object('bucket', b, 'teams', '[]'::jsonb, 'poolSafe', false), '[]'
    FROM generate_series(${end - 181 * day}::bigint, ${active - quarter}::bigint, ${quarter}::bigint) b`;
  for (const input of [99, 100, 101]) {
    yield* attempt(active, input);
  }
  yield* seal({
    bucket: active,
    witnessVersion: 1,
    poolSafe: true,
    teams: [cell.team],
    segments: true,
    cells: [cell],
  });
});

const inspect = Effect.gen(function* readHistory() {
  const daily = yield* performance(enrollment);
  const weekly = yield* report({ days: 7 }, enrollment);
  const monthly = yield* report({ days: 30 }, enrollment);
  const quarterly = yield* report({ days: 90 }, enrollment);
  const counters = yield* operations({ from: start, to: end });
  const plan = buildPlan({ ...training, counters }, []);
  return {
    periods: [daily, weekly, monthly, quarterly],
    counters,
    forecast: plan.projection.stages[0]?.providers[0],
  };
});

const finalize = Effect.gen(function* finalizeLostQuarter() {
  const sql = yield* SqlClient.SqlClient;
  yield* initializeUsageStorage;
  yield* initializeWriterClaim;
  yield* sql`INSERT INTO gateway_usage_writer VALUES (true,'example',2)`;
  yield* sql`INSERT INTO gateway_usage_progress VALUES (true,2,${active},${end})`;
  yield* sql`INSERT INTO gateway_usage_admissions SELECT delivery,bucket FROM ledger_attempts`;
  yield* sql`INSERT INTO gateway_usage_ranges VALUES (2,${lost},${lost},${end},true)`;
  yield* sql`INSERT INTO ledger_usage_losses VALUES (${lost},2,true)`;
  const release = end + 65 * 60_000;
  yield* TestClock.setTime(release);
  yield* sql`SELECT set_config('fixture.millis', ${String(release)}, false)`;
  const { zone } = training.policy;
  const window = usageWindow(release, 1, zone);
  const snapshot = yield* readUsage(window);
  const dashboard = usageAnswer({
    ...snapshot,
    window,
    zone,
    days: 1,
    breakdown: true,
    enrollment: window.ranges.map((range) => ({ ...range, total: 4 })),
  });
  assert.deepEqual(dashboard.current.pool, { tokens: 303 });
});

test("unsealed attempts leave Watch learning and full-coverage reports missing", async () => {
  const db = await startPostgres();
  vi.stubEnv("LEDGER_ZONE", training.policy.zone);
  vi.stubEnv("LEDGER_BREAKDOWN", "enabled");
  try {
    await Effect.runPromise(
      Effect.gen(function* compareCoverage() {
        yield* prepare;
        const sql = yield* SqlClient.SqlClient;
        yield* seal({
          bucket: lost,
          witnessVersion: 1,
          poolSafe: false,
          teams: [],
        });
        const control = yield* inspect;
        for (const period of control.periods) {
          assert.equal(period.current.state, "complete");
          assert.equal(period.current.pool?.input, 300);
          assert.equal(period.current.teams[0]?.totals.input, 300);
          assert.equal(period.current.models[0]?.totals.input, 300);
        }
        assert.deepEqual(
          control.periods.map((period) => period.current.personDays),
          [4, 28, 120, 360]
        );
        assert.equal(control.counters.at(-1)?.provider, "");
        assert.equal(control.forecast?.quality, "ready");

        // Model the same database with the last quarter never sealed.
        yield* sql`DELETE FROM ledger_intervals WHERE bucket = ${lost}`;
        const before = yield* inspect;
        for (const period of before.periods) {
          assert.equal(period.previous.state, "complete");
          assert.equal(period.current.state, "missing");
          assert.equal(period.current.pool, null);
          assert.equal(period.current.personDays, null);
          assert.deepEqual(period.current.teams, []);
          assert.deepEqual(period.current.models, []);
        }
        assert.equal(before.counters.length, training.counters.length - 1);
        assert.equal(before.counters.at(-1)?.bucket, active);
        assert.equal(before.counters.at(-1)?.requests, 3);
        assert.equal(before.forecast?.quality, "learning");
        assert.equal(before.forecast?.required, null);

        for (const input of [57, 81]) {
          yield* attempt(lost, input);
          assert.deepEqual(yield* inspect, before);
        }
        // The dashboard can keep the preceding 303 tokens. The lost pair
        // still supplies neither a counter nor a training observation.
        yield* finalize;
        assert.deepEqual(yield* inspect, before);
      }).pipe(Effect.provide([pgliteClient(db), TestClock.layer()]))
    );
  } finally {
    vi.unstubAllEnvs();
    await db.close();
  }
});
