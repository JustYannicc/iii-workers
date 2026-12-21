import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { quarter } from "ledger/contracts";
import { day, initialize, record, seal } from "ledger/ingest";
import {
  flushAndSealBudgetMs,
  maxTeamRequestMs,
  settlementBudgetMs,
} from "ledger/request-lifetime";
import { usageWindow } from "ledger/testing";
import { test } from "vitest";

import { rangeReady, takeoverRanges } from "../src/team/usage-loss.ts";
import { initializeUsageStorage } from "../src/team/usage-storage.ts";
import { provisional } from "../src/team/usage-turn.ts";
import { postgres } from "./team-postgres.ts";

const minute = 60_000;
const midnight = Math.floor(Date.now() / day) * day - day;
const first = midnight - quarter;
const release =
  midnight + maxTeamRequestMs + settlementBudgetMs + flushAndSealBudgetMs;
const run = async <E>(proof: Effect.Effect<void, E, SqlClient.SqlClient>) => {
  await Effect.runPromise(proof.pipe(Effect.provide(postgres)));
};

const setup = Effect.gen(function* setupSplit() {
  const sql = yield* SqlClient.SqlClient;
  yield* initialize;
  yield* initializeUsageStorage;
  yield* sql`CREATE TABLE gateway_outbox (delivery uuid PRIMARY KEY, bucket bigint NOT NULL, turn jsonb)`;
  return sql;
});

const ticket = (bucket: number) =>
  provisional(
    {
      id: randomUUID(),
      provider: "lab",
      model: "tiny",
      peakStreams: 1,
    },
    "blue",
    bucket,
    0
  );

test.each([0, 60])(
  "a takeover %i minutes plus four after midnight separates yesterday at release",
  async (minutes) => {
    await run(
      Effect.gen(function* priorDay() {
        const sql = yield* setup;
        const takeover = midnight + (minutes + 4) * minute;
        const through = Math.floor(takeover / quarter) * quarter;
        const combined = { first, through, opening: false };
        const [prefix, opening] = takeoverRanges(first, through);
        assert.ok(prefix && opening);
        assert.deepEqual(prefix, {
          first,
          through: through - quarter,
          opening: false,
        });
        assert.deepEqual(opening, { first: through, through, opening: true });
        assert.equal(release, midnight + 65 * minute);
        assert.equal(usageWindow(release, 1, "UTC").releasedTo, midnight);
        assert.equal(
          usageWindow(release - 1, 1, "UTC").releasedTo,
          midnight - day
        );

        for (const range of [prefix, opening]) {
          yield* sql`INSERT INTO gateway_usage_ranges VALUES (2,${range.first},${range.through},NULL,${range.opening})`;
          yield* sql`INSERT INTO ledger_usage_losses
        SELECT b,2,${range.opening} FROM generate_series(${range.first}::bigint,
          ${range.through}::bigint,${quarter}::bigint) b`;
        }
        assert.equal(yield* rangeReady(prefix, takeover, takeover), true);
        assert.equal(
          yield* rangeReady(combined, release, release),
          minutes === 0
        );
        const call = yield* ticket(through);
        if (minutes === 0) {
          // A 00:14 admission can run until 01:14. Model the still-open
          // request by leaving its delivery in the outbox until then.
          yield* sql`INSERT INTO gateway_usage_admissions VALUES (${call.deliveryId},${through})`;
          yield* sql`INSERT INTO gateway_outbox VALUES (${call.deliveryId},${through})`;
        }
        assert.equal(yield* rangeReady(combined, release, release), false);
        assert.equal(yield* rangeReady(opening, release, release), false);
        assert.equal(yield* rangeReady(prefix, release, release), true);
        yield* sql`UPDATE gateway_usage_ranges SET finalized_at=${release}
      WHERE generation=2 AND NOT opening`;
        const settled = midnight + 14 * minute + maxTeamRequestMs;
        if (minutes === 0) {
          yield* sql`DELETE FROM gateway_outbox`;
          assert.equal(yield* rangeReady(opening, settled, settled), false);
          assert.deepEqual(yield* record(call), { duplicate: false });
          assert.equal(yield* rangeReady(opening, settled, settled), true);
        }
        const later = Math.max(through + quarter, settled);
        assert.equal(yield* rangeReady(opening, later, later), true);
        yield* sql`UPDATE gateway_usage_ranges SET finalized_at=${later}
      WHERE generation=2 AND opening`;
        assert.deepEqual(
          yield* sql`SELECT finalized_at::float8 AS at
      FROM gateway_usage_ranges ORDER BY first_bucket`,
          [{ at: release }, { at: later }]
        );
        yield* Effect.flip(seal({ bucket: first, poolSafe: false, teams: [] }));
      })
    );
  }
);

test("range checks require both clocks and exact receipts in the original quarter", async () => {
  await run(
    Effect.gen(function* readiness() {
      const sql = yield* setup;
      const range = { first, through: midnight, opening: false };
      const closed = midnight + quarter;
      const late = first + 30 * day;
      assert.equal(yield* rangeReady(range, Number.NaN, closed), false);
      assert.equal(yield* rangeReady(range, closed, Number.NaN), false);
      assert.equal(yield* rangeReady(range, closed - 1, closed), false);
      assert.equal(yield* rangeReady(range, closed, closed - 1), false);
      assert.equal(yield* rangeReady(range, closed, closed), true);
      assert.equal(yield* rangeReady(range, late, late), true);
      assert.equal(yield* rangeReady(range, late + 1, late), false);
      const call = yield* ticket(first);
      yield* record(call);
      assert.equal(yield* rangeReady(range, closed, closed), false);
      yield* sql`INSERT INTO gateway_usage_admissions VALUES (${call.deliveryId},${midnight})`;
      assert.equal(yield* rangeReady(range, closed, closed), false);
      yield* sql`UPDATE gateway_usage_admissions SET bucket=${first},delivery=${randomUUID()}`;
      assert.equal(yield* rangeReady(range, closed, closed), false);
      yield* sql`UPDATE gateway_usage_admissions SET delivery=${call.deliveryId}`;
      assert.equal(yield* rangeReady(range, closed, closed), true);
      yield* seal({ bucket: first, poolSafe: false, teams: [] });
      assert.equal(yield* rangeReady(range, closed, closed), false);
    })
  );
});

test("a takeover reserves its opening slot at most once", () => {
  assert.deepEqual(takeoverRanges(first, first), [
    { first, through: first, opening: true },
  ]);
  assert.deepEqual(takeoverRanges(first + quarter, first), []);
});

test("upgrade only the empty single-range tables in one transaction", async () => {
  await run(
    Effect.gen(function* migrate() {
      const sql = yield* SqlClient.SqlClient;
      yield* setup;
      // Restore the original single-generation keys without changing the grants.
      yield* sql`ALTER TABLE ledger_usage_losses DROP COLUMN opening`;
      yield* sql`ALTER TABLE gateway_usage_ranges DROP COLUMN opening`;
      yield* sql`ALTER TABLE gateway_usage_ranges ADD PRIMARY KEY (generation)`;
      yield* sql`ALTER TABLE ledger_usage_losses ADD FOREIGN KEY (generation)
      REFERENCES gateway_usage_ranges(generation)`;
      yield* sql`INSERT INTO gateway_usage_progress VALUES (true,1,${first},${first})`;
      yield* Effect.flip(initializeUsageStorage);
      yield* sql`DELETE FROM gateway_usage_progress`;
      const columns = sql`SELECT attname FROM pg_attribute WHERE
      attrelid IN ('gateway_usage_ranges'::regclass,'ledger_usage_losses'::regclass)
      AND attname='opening' AND NOT attisdropped`;
      assert.deepEqual(yield* columns, []);
      // A failure after the first ALTER must leave neither table changed.
      yield* sql`ALTER TABLE gateway_usage_ranges RENAME CONSTRAINT gateway_usage_ranges_pkey TO unexpected`;
      yield* Effect.flip(initializeUsageStorage);
      assert.deepEqual(yield* columns, []);
      yield* sql`ALTER TABLE gateway_usage_ranges RENAME CONSTRAINT unexpected TO gateway_usage_ranges_pkey`;
      yield* initializeUsageStorage;
      yield* initializeUsageStorage;
      assert.equal((yield* columns).length, 2);
      yield* sql`INSERT INTO gateway_usage_ranges VALUES (2,${first},${first},NULL,false)`;
      yield* Effect.flip(
        sql`INSERT INTO ledger_usage_losses VALUES (${midnight},2,true)`
      );
      yield* Effect.flip(sql`INSERT INTO gateway_usage_ranges VALUES
      (2,${midnight},${midnight + quarter},NULL,true)`);
      yield* sql`INSERT INTO gateway_usage_ranges VALUES (2,${midnight},${midnight},NULL,true)`;
      // A marker linked to the closed prefix cannot unlock the opening slot.
      const call = yield* ticket(midnight);
      yield* sql`INSERT INTO ledger_usage_losses VALUES (${midnight},2,false)`;
      yield* sql`INSERT INTO gateway_usage_admissions VALUES (${call.deliveryId},${midnight})`;
      assert.equal((yield* Effect.flip(record(call))).reason, "sealed");
    })
  );
});
