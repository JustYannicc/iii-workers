import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { quarter } from "ledger/contracts";
import { day, initialize } from "ledger/ingest";
import { operations, performance, period, report } from "ledger/queries";
import { onTestFinished, test, vi } from "vitest";

import { usageAnswer, usageWindow } from "../../ledger/src/period.ts";
import { readUsage } from "../../ledger/src/usage-coverage.ts";
import { initializeWriterClaim } from "../src/team/usage-progress.ts";
import { initializeUsageStorage } from "../src/team/usage-storage.ts";
import { postgres } from "./team-postgres.ts";

const noEnrollment = () => Effect.succeed({ since: 0, intervals: [] });
const end = Date.UTC(2026, 0, 1);
const gap = end - quarter;
const release = end + 65 * 60_000;
const window = usageWindow(release, 1, "UTC");
const answer = Effect.gen(function* readDay() {
  const snapshot = yield* readUsage(window);
  return usageAnswer({
    ...snapshot,
    days: 1,
    zone: "UTC",
    window,
    breakdown: true,
    enrollment: window.ranges.map((r) => ({ ...r, total: 3 })),
  }).current;
});

const fixture = Effect.gen(function* restartDay() {
  const sql = yield* SqlClient.SqlClient;
  yield* TestClock.setTime(release);
  yield* initialize;
  // Watch reads the same intervals through a view in its own schema.
  yield* sql`CREATE SCHEMA pool_watch`;
  yield* sql`CREATE VIEW pool_watch.ledger_intervals AS SELECT * FROM public.ledger_intervals`;
  yield* initializeWriterClaim;
  yield* sql`INSERT INTO ledger_intervals
    SELECT b,jsonb_build_object('bucket',b,'poolSafe',b=${end - day},'teams','[]'::jsonb,'witnessVersion',1),
    CASE WHEN b=${end - day} THEN '[{"team":"blue","measuredTokens":303,"summary":{"attempts":3,"requests":3,"input":300,"output":3}}]'::jsonb
    ELSE '[]'::jsonb END FROM generate_series(${end - 7 * day}::bigint,${gap - quarter}::bigint,${quarter}) b`;
  assert.equal((yield* answer).state, "missing");
  yield* initializeUsageStorage;
  yield* sql`INSERT INTO gateway_usage_writer VALUES (true,'example',2)`;
  yield* sql`INSERT INTO gateway_usage_progress VALUES (true,2,${end - day},${end + quarter})`;
  yield* sql`INSERT INTO gateway_usage_ranges VALUES
    (2,${gap},${gap},NULL,false),(2,${end},${end},NULL,true)`;
  yield* sql`INSERT INTO ledger_usage_losses VALUES (${gap},2,false),(${end},2,true)`;
  const id = randomUUID();
  yield* sql`INSERT INTO gateway_usage_admissions VALUES (${id},${gap})`;
  yield* sql`INSERT INTO ledger_attempts VALUES (${id},${gap},'{"input":777}',NULL,NULL,false)`;
  assert.equal((yield* answer).state, "missing");
  yield* sql`UPDATE gateway_usage_ranges SET finalized_at=${end} WHERE NOT opening`;
  assert.deepEqual((yield* answer).pool, { tokens: 303 });
  return sql;
});

const run = async <E>(proof: Effect.Effect<void, E, SqlClient.SqlClient>) => {
  vi.stubEnv("LEDGER_ZONE", "UTC");
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  await Effect.runPromise(
    proof.pipe(Effect.provide(Layer.merge(postgres, TestClock.layer())))
  );
};

test("only the certified subtotal can use a finalized loss and a later opening cannot change it", async () => {
  await run(
    Effect.gen(function* checkReports() {
      const sql = yield* fixture;
      const released = yield* answer;
      // Another generation also owns a closed prefix. Its slots must
      // never be joined to this one just because both are prefixes.
      const past = end - 8 * day;
      yield* sql`UPDATE gateway_usage_progress SET first_bucket=${past}`;
      yield* sql`INSERT INTO gateway_usage_ranges VALUES
        (1,${past},${past},NULL,false),(1,${past + quarter},${past + quarter},NULL,true)`;
      yield* sql`INSERT INTO ledger_usage_losses VALUES (${past},1,false),(${past + quarter},1,true)`;
      assert.deepEqual(yield* answer, released);
      assert.equal(released.tokensPerPersonPerDay, 101);
      assert.deepEqual(released.teams, []);

      const { rows } = yield* readUsage(window);
      assert.equal(
        period(window.ranges.slice(-1), rows, null, true).state,
        "missing"
      );
      assert.equal((yield* performance(noEnrollment)).current.state, "missing");
      assert.equal(
        (yield* report({ days: 7 }, noEnrollment)).current.state,
        "missing"
      );
      assert.deepEqual(yield* operations({ from: gap, to: end }), []);
      yield* sql`UPDATE gateway_usage_ranges SET finalized_at=${end + quarter} WHERE opening`;
      assert.deepEqual(yield* answer, released);
      yield* sql`UPDATE ledger_intervals SET certificate=jsonb_set(certificate,'{bucket}',to_jsonb(${gap}::bigint))
      WHERE bucket=${end - day}`;
      assert.equal((yield* answer).state, "missing");
    })
  );
});

test("a stale claim, later seal, missing receipt, conflicting seal or incomplete store keeps the gap open", async () => {
  await run(
    Effect.gen(function* checkDamage() {
      const sql = yield* fixture;
      yield* sql`UPDATE gateway_usage_writer SET generation=3`;
      assert.equal((yield* answer).state, "missing");
      yield* sql`UPDATE gateway_usage_writer SET generation=2`;
      yield* sql`INSERT INTO ledger_intervals VALUES (${end + quarter},'{}','[]')`;
      assert.equal((yield* answer).state, "missing");
      yield* sql`DELETE FROM ledger_intervals WHERE bucket>=${end}`;
      const [saved] = yield* sql<{
        id: string;
      }>`DELETE FROM ledger_attempts RETURNING delivery::text AS id`;
      assert.ok(saved);
      assert.equal((yield* answer).state, "missing");
      yield* sql`INSERT INTO ledger_attempts VALUES (${saved.id},${gap},'{}',NULL,NULL,false)`;
      yield* sql`DELETE FROM gateway_usage_admissions`;
      assert.equal((yield* answer).state, "missing");
      yield* sql`DELETE FROM ledger_attempts`;
      assert.deepEqual((yield* answer).pool, { tokens: 303 });
      yield* sql`INSERT INTO ledger_intervals VALUES
      (${gap},jsonb_build_object('bucket',${gap}::bigint,'poolSafe',false,'teams','[]'::jsonb),'[]')`;
      assert.equal((yield* answer).state, "missing");
      yield* sql`ALTER TABLE gateway_usage_writer RENAME TO missing_claim`;
      assert.equal((yield* answer).state, "missing");
      assert.equal((yield* readUsage(window)).access, "claim");
      yield* sql`ALTER TABLE missing_claim RENAME TO gateway_usage_writer`;
      yield* sql`DELETE FROM ledger_intervals WHERE bucket=${gap}`;
      yield* sql`DROP TABLE gateway_usage_admissions`;
      assert.equal((yield* answer).state, "missing");
    })
  );
});

test("a second cursor or claim cannot be hidden by the generation join", async () => {
  await run(
    Effect.gen(function* ambiguous() {
      const sql = yield* fixture;
      yield* sql`ALTER TABLE gateway_usage_progress DROP CONSTRAINT gateway_usage_progress_pkey`;
      yield* sql`INSERT INTO gateway_usage_progress VALUES (true,3,${end - day},${end + quarter})`;
      assert.equal((yield* answer).state, "missing");
      yield* sql`DELETE FROM gateway_usage_progress WHERE generation=3`;
      assert.deepEqual((yield* answer).pool, { tokens: 303 });
      yield* sql`ALTER TABLE gateway_usage_writer DROP CONSTRAINT gateway_usage_writer_pkey`;
      yield* sql`INSERT INTO gateway_usage_writer VALUES (true,'example',3)`;
      assert.equal((yield* answer).state, "missing");
    })
  );
});

test("duplicate receipts or seals cannot decide a subtotal by row order", async () => {
  await run(
    Effect.gen(function* duplicateEvidence() {
      const sql = yield* fixture;
      yield* sql`ALTER TABLE ledger_attempts DROP CONSTRAINT ledger_attempts_pkey`;
      yield* sql`INSERT INTO ledger_attempts SELECT * FROM ledger_attempts`;
      assert.equal((yield* answer).state, "missing");
      yield* sql`DELETE FROM ledger_attempts`;
      yield* sql`DELETE FROM gateway_usage_admissions`;
      assert.deepEqual((yield* answer).pool, { tokens: 303 });
      yield* sql`ALTER TABLE ledger_intervals DROP CONSTRAINT ledger_intervals_pkey`;
      yield* sql`INSERT INTO ledger_intervals SELECT * FROM ledger_intervals WHERE bucket=${end - day}`;
      assert.equal((yield* answer).state, "missing");
    })
  );
});
