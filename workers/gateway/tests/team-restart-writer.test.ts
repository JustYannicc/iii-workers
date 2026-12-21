import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import {
  acquire,
  createLeaseTable,
  fenced,
  release,
} from "iii-effect-adapters/generation";
import type { Generation } from "iii-effect-adapters/generation";
import { quarter } from "ledger/contracts";
import { day, initialize, seal } from "ledger/ingest";
import { test } from "vitest";

import { openOutbox } from "../src/team/outbox.ts";
import { initializeUsageStorage } from "../src/team/usage-storage.ts";
import { postgres } from "./team-postgres.ts";
import { directory, start as midnight, usage } from "./team-usage-writer.ts";

const minute = 60_000;
const start = midnight - quarter;
const take = (previous?: Generation) =>
  Effect.gen(function* replace() {
    if (previous) {
      yield* release(previous);
    }
    const token = yield* acquire("example", randomUUID(), 4 * day);
    const writer = yield* openOutbox(token);
    const begin = (id = randomUUID()) =>
      fenced(
        token,
        writer.begin(
          { id, provider: "lab", model: "tiny", peakStreams: 1 },
          "blue",
          id,
          0,
          directory
        )
      ).pipe(Effect.as(id));
    const finish = (id: string) =>
      fenced(token, writer.finish(id, "ok", usage, "terminal", id));
    return { token, writer, begin, finish };
  });

const setup = Effect.gen(function* restartFixture() {
  const sql = yield* SqlClient.SqlClient;
  yield* createLeaseTable;
  yield* sql`CREATE SCHEMA fixture`;
  yield* sql`CREATE TABLE fixture.instant (millis bigint)`;
  yield* sql`INSERT INTO fixture.instant VALUES (${start - 1})`;
  yield* sql`CREATE FUNCTION fixture.clock_timestamp() RETURNS timestamptz
    LANGUAGE sql AS 'SELECT to_timestamp(millis / 1000.0) FROM fixture.instant'`;
  yield* sql`SET search_path TO public, fixture, pg_catalog`;
  const at = (time: number) =>
    sql`UPDATE fixture.instant SET millis=${time}`.pipe(
      Effect.andThen(TestClock.setTime(time))
    );
  const ranges = sql<{
    first: number;
    through: number;
    closed: number | null;
  }>`SELECT
    first_bucket::float8 AS first, through_bucket::float8 AS through,
    finalized_at::float8 AS closed FROM gateway_usage_ranges ORDER BY first_bucket`;
  yield* initialize;
  yield* initializeUsageStorage;
  const first = yield* take();
  yield* at(start + 1);
  return { sql, first, at, ranges };
});
const run = async <E>(proof: Effect.Effect<void, E, SqlClient.SqlClient>) => {
  await Effect.runPromise(
    proof.pipe(Effect.provide(Layer.merge(postgres, TestClock.layer())))
  );
};

test.each([4, 64])(
  "takeover %i minutes after the boundary closes the prefix independently",
  async (offset) => {
    await run(
      Effect.gen(function* closePrefix() {
        const { sql, first, at, ranges } = yield* setup;
        for (let i = 0; i < 2; i += 1) {
          yield* first.finish(yield* first.begin());
        }
        const interrupted = yield* first.begin();
        yield* at(midnight + offset * minute);
        const second = yield* take(first.token);
        yield* Effect.flip(first.finish(interrupted));
        yield* Effect.flip(first.writer.certify);
        assert.equal(yield* second.writer.flush, 3);
        const opening = offset === 4 ? midnight : midnight + 4 * quarter;
        const admitted = opening + (offset === 4 ? 14 : 4) * minute;
        yield* at(admitted);
        const id = yield* second.begin();
        assert.deepEqual(yield* ranges, [
          { first: start, through: opening - quarter, closed: null },
          { first: opening, through: opening, closed: null },
        ]);
        const releaseAt = midnight + 65 * minute;
        yield* at(releaseAt);
        yield* second.writer.certify;
        assert.deepEqual(yield* ranges, [
          { first: start, through: opening - quarter, closed: releaseAt },
          { first: opening, through: opening, closed: null },
        ]);
        yield* at(admitted + 60 * minute);
        yield* second.finish(id);
        yield* second.writer.flush;
        assert.equal((yield* ranges)[1]?.closed, null);
        yield* second.writer.certify;
        assert.deepEqual(yield* ranges, [
          { first: start, through: opening - quarter, closed: releaseAt },
          { first: opening, through: opening, closed: admitted + 60 * minute },
        ]);
        assert.deepEqual(
          yield* sql`SELECT 1 FROM ledger_intervals WHERE bucket<=${opening}`,
          []
        );
      })
    );
  }
);

test("same-quarter restarts inherit one reservation and need both clocks and every receipt", async () => {
  await run(
    Effect.gen(function* inherit() {
      const { sql, first, at, ranges } = yield* setup;
      const id = yield* first.begin();
      const second = yield* take(first.token);
      const third = yield* take(second.token);
      assert.equal(yield* third.writer.flush, 1);
      yield* Effect.flip(third.begin(id));
      const pending = yield* third.begin();
      yield* at(midnight);
      yield* third.writer.certify;
      yield* third.finish(pending);
      yield* third.writer.flush;
      yield* at(midnight - 1);
      yield* TestClock.setTime(midnight);
      yield* third.writer.certify;
      yield* at(midnight);
      yield* TestClock.setTime(midnight - 1);
      yield* third.writer.certify;
      assert.deepEqual(yield* ranges, [
        { first: start, through: start, closed: null },
      ]);
      yield* at(midnight);
      yield* sql`INSERT INTO gateway_outbox(delivery,bucket,turn) VALUES
      (${randomUUID()},${start},'{"kind":"tool_week"}')`;
      yield* third.writer.certify;
      assert.deepEqual(yield* ranges, [
        { first: start, through: start, closed: midnight },
      ]);
      yield* at(start + 1);
      yield* Effect.flip(third.begin());
      yield* Effect.flip(seal({ bucket: start, poolSafe: false, teams: [] }));
      assert.deepEqual(
        yield* sql`SELECT generation::int FROM ledger_usage_losses`,
        [{ generation: 2 }]
      );
    })
  );
});

test("a lost receipt, a missing slot or a mismatched owner cannot complete a range", async () => {
  await run(
    Effect.gen(function* damaged() {
      const { sql, first, at, ranges } = yield* setup;
      const id = yield* first.begin();
      yield* at(midnight);
      const second = yield* take(first.token);
      yield* at(start + 1);
      yield* Effect.flip(second.begin());
      yield* at(midnight);
      yield* sql`DELETE FROM gateway_outbox WHERE delivery=${id}`;
      yield* second.writer.certify;
      assert.equal((yield* ranges)[0]?.closed, null);
      yield* sql`DELETE FROM gateway_usage_admissions`;
      yield* sql`DELETE FROM ledger_usage_losses WHERE bucket=${start}`;
      yield* second.writer.certify;
      assert.equal((yield* ranges)[0]?.closed, null);
      yield* sql`INSERT INTO ledger_usage_losses VALUES (${start},2,false)`;
      yield* sql`UPDATE gateway_usage_progress SET generation=1`;
      yield* Effect.flip(second.writer.certify);
      assert.equal((yield* ranges)[0]?.closed, null);
      yield* Effect.flip(take(second.token));
      assert.deepEqual(
        yield* sql`SELECT generation::int FROM gateway_usage_writer`,
        [{ generation: 2 }]
      );
    })
  );
});

test("a failed seal leaves its own hole and a stale cursor rolls back a successful seal", async () => {
  await run(
    Effect.gen(function* failedSeal() {
      const { sql, first, at, ranges } = yield* setup;
      yield* Effect.flip(
        sql.withTransaction(
          first.begin().pipe(Effect.andThen(Effect.fail("rollback")))
        )
      );
      assert.deepEqual(yield* sql`SELECT 1 FROM gateway_usage_admissions`, []);
      yield* at(midnight);
      assert.equal(yield* first.writer.certify, false);
      yield* at(midnight + quarter);
      assert.equal(yield* first.writer.certify, true);
      yield* sql`UPDATE gateway_usage_progress SET next_bucket=${start}`;
      yield* Effect.flip(first.writer.certify);
      assert.deepEqual(yield* sql`SELECT 1 FROM ledger_intervals`, []);
      yield* sql`UPDATE gateway_usage_progress SET next_bucket=${midnight}`;
      assert.equal(yield* first.writer.certify, true);
      yield* take(first.token);
      assert.deepEqual(yield* ranges, [
        {
          first: midnight + quarter,
          through: midnight + quarter,
          closed: null,
        },
      ]);
      assert.deepEqual(
        yield* sql`SELECT bucket::float8 FROM ledger_intervals`,
        [{ bucket: midnight }]
      );
    })
  );
});

test("takeover refuses a future delivery, a stale cursor and a seal in the unprocessed tail", async () => {
  await run(
    Effect.gen(function* contradictory() {
      const { sql, first, at, ranges } = yield* setup;
      yield* first.begin();
      yield* release(first.token);
      const token = yield* acquire("example", randomUUID(), 4 * day);
      yield* at(start - 1);
      yield* Effect.flip(openOutbox(token));
      yield* at(midnight);
      yield* sql`UPDATE gateway_usage_progress SET next_bucket=${midnight + 2 * quarter}`;
      yield* Effect.flip(openOutbox(token));
      yield* sql`UPDATE gateway_usage_progress SET next_bucket=${start}`;
      yield* seal({ bucket: start, poolSafe: false, teams: [] });
      yield* Effect.flip(openOutbox(token));
      assert.deepEqual(yield* ranges, []);
      assert.deepEqual(yield* sql`SELECT ready FROM gateway_outbox`, [
        { ready: false },
      ]);
      assert.deepEqual(
        yield* sql`SELECT bucket::float8 FROM ledger_intervals`,
        [{ bucket: start }]
      );
      yield* sql`DELETE FROM gateway_usage_progress`;
      yield* Effect.flip(openOutbox(token));
    })
  );
});

test("a long outage cannot manufacture evidence beyond receipt retention", async () => {
  await run(
    Effect.gen(function* unavailable() {
      const { first, at, ranges } = yield* setup;
      yield* release(first.token);
      const opening = start + 31 * day;
      yield* at(opening);
      const replacement = yield* take();
      yield* at(opening + quarter);
      yield* replacement.writer.certify;
      assert.deepEqual(yield* ranges, [
        { first: opening, through: opening, closed: opening + quarter },
      ]);
    })
  );
});

test("a legacy writer keeps its startup mode when provisioned and the next owner starts fresh", async () => {
  await Effect.runPromise(
    Effect.gen(function* upgrade() {
      const sql = yield* SqlClient.SqlClient;
      yield* createLeaseTable;
      const legacy = yield* take();
      assert.equal(legacy.writer.restartTracking, false);
      yield* initializeUsageStorage;
      yield* legacy.finish(yield* legacy.begin());
      yield* legacy.writer.flush;
      yield* legacy.writer.certify;
      assert.deepEqual(
        yield* sql`SELECT 1 FROM gateway_usage_progress UNION ALL SELECT 1 FROM gateway_usage_admissions`,
        []
      );
      const next = yield* take(legacy.token);
      assert.equal(next.writer.restartTracking, true);
      assert.deepEqual(
        yield* sql`SELECT generation::int FROM gateway_usage_progress`,
        [{ generation: 2 }]
      );
      assert.deepEqual(yield* sql`SELECT 1 FROM ledger_usage_losses`, []);
    }).pipe(Effect.provide(postgres))
  );
});
