import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { bucketTime, quarter } from "ledger/contracts";
import { day, initialize, record, restartTables, seal } from "ledger/ingest";
import { test } from "vitest";

import { initializeUsageStorage } from "../src/team/usage-storage.ts";
import { provisional } from "../src/team/usage-turn.ts";
import { postgres } from "./team-postgres.ts";

const bucket = bucketTime(Date.now()) - day;
const attempt = (at = bucket) =>
  provisional(
    { id: randomUUID(), provider: "lab", model: "tiny", peakStreams: 1 },
    "blue",
    at,
    0
  );
const certificate = (at = bucket) => ({
  bucket: at,
  poolSafe: false,
  teams: [],
});
const run = async <E>(proof: Effect.Effect<void, E, SqlClient.SqlClient>) => {
  await Effect.runPromise(proof.pipe(Effect.provide(postgres)));
};

test("provisioning adds no coverage and does not change ordinary writes or replays", async () => {
  await run(
    Effect.gen(function* legacy() {
      const sql = yield* SqlClient.SqlClient;
      yield* initialize;
      assert.equal(yield* restartTables, "absent");
      const prior = yield* attempt();
      assert.deepEqual(yield* record(prior), { duplicate: false });
      yield* seal(certificate());
      yield* initializeUsageStorage;
      yield* initializeUsageStorage;
      assert.equal(yield* restartTables, "ready");
      assert.deepEqual(
        yield* sql`SELECT 1 FROM gateway_usage_progress
      UNION ALL SELECT 1 FROM gateway_usage_ranges
      UNION ALL SELECT 1 FROM ledger_usage_losses
      UNION ALL SELECT 1 FROM gateway_usage_admissions`,
        []
      );
      assert.deepEqual(yield* record(prior), { duplicate: true });
      assert.deepEqual(yield* seal(certificate()), { duplicate: true });
      const next = bucket + quarter;
      assert.deepEqual(yield* record(yield* attempt(next)), {
        duplicate: false,
      });
      assert.deepEqual(yield* seal(certificate(next)), { duplicate: false });
    })
  );
});

test("pending accepts only admitted receipts, final accepts only exact replays, neither can seal", async () => {
  await run(
    Effect.gen(function* reserved() {
      const sql = yield* SqlClient.SqlClient;
      yield* initialize;
      yield* initializeUsageStorage;
      const admitted = yield* attempt();
      const late = yield* attempt();
      const other = yield* attempt();
      yield* sql`INSERT INTO gateway_usage_admissions VALUES
      (${admitted.deliveryId}, ${bucket}), (${late.deliveryId}, ${bucket}),
      (${other.deliveryId}, ${bucket + quarter})`;
      yield* sql`INSERT INTO gateway_usage_ranges VALUES (2,${bucket},${bucket},NULL)`;
      yield* sql`INSERT INTO ledger_usage_losses VALUES (${bucket},2)`;
      assert.equal((yield* Effect.flip(seal(certificate()))).reason, "sealed");
      assert.equal(
        (yield* Effect.flip(record(yield* attempt()))).reason,
        "sealed"
      );
      assert.equal((yield* Effect.flip(record(other))).reason, "sealed");
      assert.deepEqual(yield* record(admitted), { duplicate: false });
      yield* sql`UPDATE gateway_usage_ranges SET finalized_at=${bucket + quarter}`;
      assert.equal((yield* Effect.flip(seal(certificate()))).reason, "sealed");
      assert.equal((yield* Effect.flip(record(late))).reason, "sealed");
      assert.deepEqual(yield* record(admitted), { duplicate: true });
      const changed = { ...admitted, turn: { ...admitted.turn, final: false } };
      assert.equal((yield* Effect.flip(record(changed))).reason, "conflict");
      assert.deepEqual(yield* sql`SELECT delivery FROM ledger_attempts`, [
        { delivery: admitted.deliveryId },
      ]);
      assert.deepEqual(yield* sql`SELECT 1 FROM ledger_intervals`, []);
      assert.deepEqual(yield* seal(certificate(bucket + quarter)), {
        duplicate: false,
      });
    })
  );
});

test("either side of an incomplete reservation prevents writes, including a generation mismatch", async () => {
  await run(
    Effect.gen(function* partial() {
      const sql = yield* SqlClient.SqlClient;
      yield* initialize;
      yield* initializeUsageStorage;
      const first = yield* attempt();
      const second = yield* attempt(bucket + quarter);
      yield* sql`INSERT INTO gateway_usage_admissions VALUES
      (${first.deliveryId}, ${bucket}), (${second.deliveryId}, ${bucket + quarter})`;
      yield* sql`INSERT INTO gateway_usage_ranges VALUES (2,${bucket},${bucket},NULL)`;
      yield* sql`INSERT INTO ledger_usage_losses VALUES (${bucket + quarter},2)`;
      for (const delivery of [first, second]) {
        assert.equal((yield* Effect.flip(record(delivery))).reason, "sealed");
        assert.equal(
          (yield* Effect.flip(seal(certificate(delivery.turn.bucket)))).reason,
          "sealed"
        );
      }
      yield* sql`INSERT INTO gateway_usage_ranges VALUES (3,${bucket + quarter},${bucket + quarter},NULL)`;
      assert.equal((yield* Effect.flip(record(second))).reason, "sealed");
      assert.equal(
        (yield* Effect.flip(seal(certificate(bucket + quarter)))).reason,
        "sealed"
      );
    })
  );
});

test("ranges cannot overlap, be moved off quarter boundaries or complete outside the receipt window", async () => {
  await run(
    Effect.gen(function* bounds() {
      const sql = yield* SqlClient.SqlClient;
      yield* initialize;
      yield* initializeUsageStorage;
      const last = bucket + quarter;
      yield* sql`INSERT INTO gateway_usage_ranges VALUES (2,${bucket},${last},NULL)`;
      for (const [from, through] of [
        [last, last + quarter],
        [last + quarter + 1, last + 2 * quarter],
        [last + quarter, last + quarter + 1],
        [last + 2 * quarter, last + quarter],
      ] as const) {
        yield* Effect.flip(
          sql`INSERT INTO gateway_usage_ranges VALUES (3,${from},${through},NULL)`
        );
      }
      yield* sql`INSERT INTO gateway_usage_ranges VALUES (3,${last + quarter},${last + quarter},NULL)`;
      for (const time of [last + quarter - 1, bucket + 30 * day + 1]) {
        yield* Effect.flip(
          sql`UPDATE gateway_usage_ranges SET finalized_at=${time} WHERE generation=2`
        );
      }
      yield* sql`UPDATE gateway_usage_ranges SET finalized_at=${bucket + 30 * day} WHERE generation=2`;
      yield* sql`INSERT INTO ledger_usage_losses VALUES (${bucket},2)`;
      yield* Effect.flip(
        sql`INSERT INTO ledger_usage_losses VALUES (${bucket},3)`
      );
      yield* Effect.flip(
        sql`INSERT INTO ledger_usage_losses VALUES (${last},4)`
      );
      const id = randomUUID();
      yield* sql`INSERT INTO gateway_usage_admissions VALUES (${id},${bucket})`;
      yield* Effect.flip(
        sql`INSERT INTO gateway_usage_admissions VALUES (${id},${last})`
      );
    })
  );
});

test("a stale snapshot, filtered table or partial restore cannot bypass the exclusion", async () => {
  await run(
    Effect.gen(function* unavailable() {
      const sql = yield* SqlClient.SqlClient;
      yield* initialize;
      const stale = sql.withTransaction(
        Effect.gen(function* staleSnapshot() {
          yield* sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ`;
          assert.equal(yield* restartTables, "invalid");
          yield* Effect.flip(seal(certificate()));
        })
      );
      yield* stale;
      yield* initializeUsageStorage;
      yield* stale;
      yield* sql`ALTER TABLE ledger_usage_losses ENABLE ROW LEVEL SECURITY`;
      yield* Effect.flip(initializeUsageStorage);
      yield* Effect.flip(seal(certificate()));
      yield* sql`ALTER TABLE ledger_usage_losses DISABLE ROW LEVEL SECURITY`;
      yield* sql`DROP TABLE ledger_usage_losses`;
      yield* Effect.flip(initializeUsageStorage);
      yield* Effect.flip(record(yield* attempt()));
      assert.equal(yield* restartTables, "invalid");
      assert.deepEqual(yield* sql`SELECT 1 FROM ledger_intervals`, []);
    })
  );
});

test("every slot of an inclusive range requires the matching reservation", async () => {
  await run(
    Effect.gen(function* inclusive() {
      const sql = yield* SqlClient.SqlClient;
      yield* initialize;
      yield* initializeUsageStorage;
      const last = bucket + 2 * quarter;
      yield* sql`INSERT INTO gateway_usage_ranges VALUES (2,${bucket},${last},NULL)`;
      for (const at of [bucket, bucket + quarter, last]) {
        const delivery = yield* attempt(at);
        yield* sql`INSERT INTO gateway_usage_admissions VALUES (${delivery.deliveryId},${at})`;
        assert.equal(
          (yield* Effect.flip(seal(certificate(at)))).reason,
          "sealed"
        );
        assert.equal((yield* Effect.flip(record(delivery))).reason, "sealed");
        yield* sql`INSERT INTO ledger_usage_losses VALUES (${at},2)`;
        assert.deepEqual(yield* record(delivery), { duplicate: false });
      }
      for (const at of [bucket - quarter, last + quarter]) {
        assert.deepEqual(yield* seal(certificate(at)), { duplicate: false });
      }
    })
  );
});

test("a shadow table cannot replace a missing or hidden reservation store", async () => {
  await run(
    Effect.gen(function* shadow() {
      const sql = yield* SqlClient.SqlClient;
      yield* initialize;
      yield* initializeUsageStorage;
      yield* sql`CREATE SCHEMA other`;
      yield* sql`ALTER TABLE ledger_usage_losses SET SCHEMA other`;
      assert.equal(yield* restartTables, "invalid");
      yield* sql`SET search_path TO public, other`;
      assert.equal(yield* restartTables, "invalid");
      yield* sql`CREATE TABLE public.ledger_usage_losses (LIKE other.ledger_usage_losses)`;
      yield* Effect.flip(initializeUsageStorage);
      yield* Effect.flip(seal(certificate()));
      yield* sql`DROP TABLE public.ledger_usage_losses`;
      yield* sql`ALTER TABLE other.ledger_usage_losses SET SCHEMA public`;
      assert.equal(yield* restartTables, "ready");
    })
  );
});
