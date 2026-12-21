import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { graceMs, weekMs } from "@iii-workers/pools-tools/report";
import type { PreparedUsage } from "@iii-workers/pools-tools/server";
import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import {
  acquire,
  createLeaseTable,
  release,
} from "iii-effect-adapters/generation";
import { recordToolWeek } from "ledger/ingest";
import { test } from "vitest";

import { recover, usageMaintenance } from "../src/team/managed-recovery.ts";
import { openOutbox } from "../src/team/outbox.ts";
import { weekId } from "../src/team/tool-outbox.ts";
import { WriterSignals } from "../src/team/writer-signals.ts";
import { postgres } from "./team-postgres.ts";
import { configFor, directory, vaultFixture } from "./team-vault-fixture.ts";
import { collectSignals } from "./writer-signals.ts";

const pool = "fixture";
const week = "2026-01-05";
const start = Date.parse(week);
const closed = start + weekMs + graceMs;
const action = {
  connector: "jira",
  action: "get_issue",
  count: 2,
  failures: 1,
};
const payload = JSON.stringify({
  week,
  count: 6,
  failures: 3,
  recognized: 6,
  actions: [{ ...action, count: 6, failures: 3 }],
});
const delivery = weekId(pool, week);
const turn = { kind: "tool_week", week, payload };
const writer = (enabled: boolean) =>
  Effect.gen(function* acquireWriter() {
    const token = yield* acquire(pool, randomUUID(), 2 * weekMs);
    return { token, outbox: yield* openOutbox(token, enabled) };
  });

const clock = Effect.gen(function* controlledTime() {
  const sql = yield* SqlClient.SqlClient;
  yield* createLeaseTable;
  yield* sql`CREATE SCHEMA fixture`;
  yield* sql`CREATE TABLE fixture.instant (millis bigint)`;
  yield* sql`INSERT INTO fixture.instant VALUES (${start - 1})`;
  yield* sql`CREATE FUNCTION fixture.clock_timestamp() RETURNS timestamptz
    LANGUAGE sql AS 'SELECT to_timestamp(millis / 1000.0) FROM fixture.instant'`;
  yield* sql`SET search_path TO public, fixture, pg_catalog`;
  const at = (time: number) => sql`UPDATE fixture.instant SET millis=${time}`;
  return { sql, at };
});

const setup = Effect.gen(function* open() {
  const { sql, at } = yield* clock;
  const { token, outbox } = yield* writer(true);
  const { tools } = outbox;
  assert.ok(tools);
  yield* at(start);
  const queue = sql`SELECT delivery,bucket::float8,turn,ready FROM gateway_outbox`;
  const ledger = sql`SELECT week,payload,recorded_at::float8 FROM ledger_tool_weeks`;
  return { sql, tools, outbox, token, at, queue, ledger };
});

const count = (tools: PreparedUsage, people = 3) =>
  Effect.gen(function* collect() {
    for (let i = 0; i < people; i += 1) {
      const hold = yield* tools.prepare();
      const claim = hold();
      assert.equal(
        yield* claim.accept(
          `private-caller-${i}`,
          [{ week, ...action }],
          73,
          "a".repeat(64)
        ),
        true
      );
      claim.release();
    }
  });

const run = async <E>(program: Effect.Effect<void, E, SqlClient.SqlClient>) => {
  await Effect.runPromise(
    program.pipe(Effect.provide(Layer.merge(postgres, TestClock.layer())))
  );
};

test("only a newly inserted release enters the queue, in the same transaction", async () => {
  await run(
    Effect.gen(function* atomic() {
      const { sql, tools, outbox, token, at, queue, ledger } = yield* setup;
      yield* count(tools);
      yield* at(closed - 1);
      yield* tools.flush();
      assert.deepEqual(yield* queue, []);
      yield* at(closed);
      yield* sql`ALTER TABLE gateway_outbox ADD CONSTRAINT refuse CHECK (NOT ready)`;
      assert.equal(yield* Effect.isFailure(tools.flush()), true);
      assert.deepEqual(yield* sql`SELECT * FROM pool_tool_weeks`, []);
      yield* sql`ALTER TABLE gateway_outbox DROP CONSTRAINT refuse`;
      yield* tools.flush();
      yield* tools.flush();
      assert.match(delivery, /^[a-f0-9-]{14}8/u);
      assert.notEqual(delivery, weekId("other", week));
      assert.notEqual(delivery, weekId(pool, "2026-01-12"));
      const expected = [{ delivery, bucket: closed, turn, ready: true }];
      assert.deepEqual(yield* queue, expected);
      assert.equal(yield* outbox.flush, 0);
      assert.deepEqual(yield* sql`SELECT * FROM ledger_attempts`, []);
      assert.deepEqual(yield* ledger, []);
      yield* release(token);
      const next = yield* writer(false);
      assert.equal(next.outbox.tools, null);
      assert.equal(yield* Effect.isFailure(outbox.flushWeeks), true);
      assert.equal(yield* Effect.isFailure(tools.prepare()), true);
      assert.deepEqual(yield* queue, expected);
      yield* sql`CREATE TABLE block_delete(id uuid REFERENCES gateway_outbox)`;
      yield* sql`INSERT INTO block_delete VALUES (${delivery})`;
      assert.equal(yield* Effect.isFailure(next.outbox.flushWeeks), true);
      assert.deepEqual(yield* ledger, []);
      assert.deepEqual(yield* queue, expected);
      yield* sql`DROP TABLE block_delete`;
      yield* usageMaintenance(next.outbox).drain;
      assert.deepEqual(yield* ledger, [{ week, payload, recorded_at: closed }]);
      assert.deepEqual(yield* queue, []);
    })
  );
});

test.each([0, 1, 2, 3])(
  "drain publishes only a qualified week with %i callers",
  async (n) => {
    await run(
      Effect.gen(function* drain() {
        const { sql, tools, outbox, at, queue, ledger } = yield* setup;
        yield* count(tools, n);
        yield* at(closed);
        yield* usageMaintenance(outbox).drain;
        assert.deepEqual(
          yield* ledger,
          n === 3 ? [{ week, payload, recorded_at: closed }] : []
        );
        assert.deepEqual(yield* queue, []);
        assert.deepEqual(
          yield* sql`SELECT week FROM pool_tool_weeks`,
          n === 3 ? [{ week }] : []
        );
      })
    );
  }
);

test("a duplicate or conflicting week ends delivery without replacing the first", async () => {
  await run(
    Effect.gen(function* replay() {
      const { tools, outbox, at, queue, ledger, sql } = yield* setup;
      yield* count(tools);
      yield* at(closed);
      yield* tools.flush();
      yield* recordToolWeek({ week, payload });
      const before = yield* ledger;
      yield* at(closed + 1000);
      assert.deepEqual(yield* outbox.flushWeeks, {
        delivered: 1,
        conflict: false,
      });
      const changed = payload.replaceAll('":6', '":9');
      const other = JSON.stringify({ ...turn, payload: changed });
      yield* sql`INSERT INTO gateway_outbox VALUES (${delivery},${closed},${other}::jsonb,true)`;
      const { signals, events } = collectSignals();
      const drain = usageMaintenance(outbox).drain.pipe(
        Effect.provideService(WriterSignals, signals)
      );
      yield* sql`CREATE TABLE refuse_delete(id uuid REFERENCES gateway_outbox)`;
      yield* sql`INSERT INTO refuse_delete VALUES (${delivery})`;
      yield* drain;
      assert.deepEqual(events, []);
      assert.equal((yield* queue).length, 1);
      yield* sql`DROP TABLE refuse_delete`;
      yield* drain;
      assert.deepEqual(events, ["tool_week_conflict"]);
      yield* sql`INSERT INTO gateway_outbox VALUES (${delivery},${closed},${other}::jsonb,true)`;
      assert.deepEqual(yield* outbox.flushWeeks, {
        delivered: 1,
        conflict: true,
      });
      assert.deepEqual(yield* outbox.flushWeeks, {
        delivered: 0,
        conflict: false,
      });
      assert.deepEqual(yield* ledger, before);
      assert.deepEqual(yield* queue, []);
    })
  );
});

test("an inherited release must match the exact envelope, pool, Monday and close", async () => {
  await run(
    Effect.gen(function* validate() {
      const { sql, outbox, at, ledger } = yield* setup;
      yield* at(closed);
      for (const row of [
        { ...turn, extra: "private-marker" },
        {
          ...turn,
          payload: payload.replace("{", '{"extra":"private-marker",'),
        },
        { ...turn, week: "2026-01-12" },
      ]) {
        yield* sql`INSERT INTO gateway_outbox VALUES (${delivery},${closed},${JSON.stringify(row)}::jsonb,true)`;
        const failure = yield* Effect.flip(outbox.flushWeeks);
        assert.equal(failure._tag, "InvalidAttempt");
        assert.doesNotMatch(JSON.stringify(failure), /private-marker/u);
        yield* sql`DELETE FROM gateway_outbox`;
      }
      for (const [id, bucket] of [
        [weekId("other", week), closed],
        [delivery, closed - 1],
      ] as const) {
        yield* sql`INSERT INTO gateway_outbox VALUES (${id},${bucket},${JSON.stringify(turn)}::jsonb,true)`;
        assert.equal(yield* Effect.isFailure(outbox.flushWeeks), true);
        yield* sql`DELETE FROM gateway_outbox`;
      }
      assert.deepEqual(yield* ledger, []);
    })
  );
});

test("managed recovery opens the collector and its periodic pass publishes without a drain", async () => {
  await Effect.runPromise(
    Effect.gen(function* periodic() {
      const { sql, at } = yield* clock;
      const config = {
        ...configFor(yield* directory),
        tools: true,
        ttlMs: 2 * weekMs,
      };
      const { backend } = yield* vaultFixture;
      const token = yield* acquire(config.pool, config.owner, config.ttlMs);
      const state = yield* recover(config, token).pipe(Effect.provide(backend));
      const { tools } = state.outbox;
      assert.ok(tools);
      yield* at(start);
      yield* count(tools);
      yield* at(closed);
      const published = sql`SELECT week,payload FROM ledger_tool_weeks`.pipe(
        Effect.repeat({ while: (rows) => rows.length === 0, times: 100 })
      );
      assert.deepEqual(
        yield* Effect.raceFirst(published, state.weekTick).pipe(
          Effect.timeout(3000)
        ),
        [{ week, payload }]
      );
      assert.deepEqual(yield* sql`SELECT * FROM gateway_outbox`, []);
    }).pipe(Effect.scoped, Effect.provide(postgres))
  );
});

test.each(["queued", "recorded"])(
  "a restored %s week wins over a different new local sample",
  async (state) => {
    await run(
      Effect.gen(function* keepFirst() {
        const { sql, tools, outbox, at, queue, ledger } = yield* setup;
        yield* count(tools);
        yield* at(closed);
        const original = payload.replaceAll('":6', '":9');
        const prior = JSON.stringify({ ...turn, payload: original });
        yield* sql`INSERT INTO gateway_outbox VALUES (${delivery},${closed},${prior}::jsonb,true)`;
        if (state === "recorded") {
          yield* outbox.flushWeeks;
        }
        const before = yield* queue;
        yield* tools.flush();
        assert.deepEqual(yield* queue, before);
        yield* outbox.flushWeeks;
        assert.equal((yield* tools.report()).weeks.at(-1)?.count, null);
        assert.deepEqual(yield* sql`SELECT * FROM pool_tool_weeks`, []);
        assert.deepEqual(yield* queue, []);
        assert.deepEqual(yield* ledger, [
          { week, payload: original, recorded_at: closed },
        ]);
      })
    );
  }
);
