import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import { TestClock } from "effect/testing";
import { testLayer } from "iii-effect";
import { layer as sqlLayer } from "iii-effect-adapters/sql-client";
import { quarter } from "ledger/contracts";
import { day, seal } from "ledger/ingest";
import { afterEach, test, vi } from "vitest";

import { completed } from "../src/team/usage-turn.ts";
import { directory, start, end, writer, usage } from "./team-usage-writer.ts";

const hour = 4 * quarter;
afterEach(() => {
  vi.unstubAllEnvs();
});

test("two people across quarters never qualify and no witnesses escape", async () => {
  const pool = writer();
  await pool.add(start, "first");
  await pool.add(start + quarter, "second");
  await pool.add(end - quarter, "first");
  assert.deepEqual(pool.close(), {
    bucket: end - quarter,
    witnessVersion: 1,
    poolSafe: false,
    poolDaySafe: false,
    cells: [],
    segments: false,
    teams: [],
  });
});

test.each([
  { zone: "UTC", from: start, hours: 24 },
  { zone: "America/Santiago", from: Date.UTC(2026, 8, 6, 4), hours: 23 },
  { zone: "America/Havana", from: Date.UTC(2026, 10, 1, 4), hours: 25 },
])(
  "three distinct owners across a $hours-hour day in $zone",
  async ({ zone, from, hours }) => {
    const to = from + hours * hour;
    const pool = writer(from, zone);
    await pool.add(from, "first");
    await pool.add(from + hour, "second");
    await pool.add(to - quarter, "third");
    await pool.add(to, "fourth");
    assert.deepEqual(pool.close(to), {
      bucket: to - quarter,
      witnessVersion: 1,
      poolSafe: false,
      poolDaySafe: true,
      cells: [],
      segments: false,
      teams: [],
    });
    await pool.add(to + hour, "fifth");
    assert.equal(pool.close(to + day).poolDaySafe, false);
  }
);

test("two contributors across the day and a denied third never qualify", async () => {
  const pool = writer();
  await pool.add(start, "first");
  await pool.add(start + hour, "second");
  const denied = await pool.admit(end - quarter, "third");
  await pool.settle(
    Effect.runSync(completed(denied, "denied", true, usage)),
    "third"
  );
  assert.equal(pool.close().poolDaySafe, false);
});

test("a restart cannot inherit witnesses or certify a partial day", async () => {
  const prior = writer();
  await prior.add(start, "first");
  await prior.add(start, "second");
  const replacement = writer(start + hour);
  await replacement.add(start + hour, "third");
  await replacement.add(start + hour, "fourth");
  assert.equal(replacement.close().poolDaySafe, false);
  const partial = writer(start + hour);
  await partial.add(end - quarter, "first");
  await partial.add(end - quarter, "second");
  await partial.add(end - quarter, "third");
  const last = partial.close();
  assert.equal(last.poolSafe, true);
  assert.equal(last.poolDaySafe, false);
});

test.each([
  { ...directory, directoryRevision: 2 },
  { ...directory, directoryHistory: "b".repeat(64) },
  { ...directory, directoryHistory: "" },
])(
  "directory change %# supplies no third witness and preserves a qualified day",
  async (changed) => {
    const pool = writer();
    await pool.add(start, "first");
    await pool.add(start + quarter, "second");
    await pool.add(end - quarter, "first-renamed", changed);
    assert.equal(pool.close().poolDaySafe, false);
    const qualified = writer();
    await qualified.add(start, "first");
    await qualified.add(start + quarter, "second");
    await qualified.add(start + hour, "third");
    await qualified.add(end - quarter, "first-renamed", changed);
    assert.equal(qualified.close().poolDaySafe, true);
  }
);

test.each([false, true])(
  "a frozen day with an idle last quarter and delivery gap = %s",
  async (gap) => {
    const pool = writer();
    await pool.add(start, "first");
    await pool.add(start, "second");
    await pool.add(start, "third");
    pool.history.observe(end);
    assert.equal(pool.history.candidate()?.certificate.poolSafe, true);
    pool.history.advance(!gap);
    const last = pool.close();
    assert.equal(last.poolDaySafe, !gap);
    assert.equal(last.poolSafe, false);
    assert.equal(last.segments, true);
  }
);

test("Ledger stores the witness version and preserves legacy seals", async () => {
  const pool = writer();
  await pool.add(start, "first");
  await pool.add(start + hour, "second");
  await pool.add(start + 2 * hour, "third");
  const last = pool.close();
  const prior = {
    bucket: start,
    poolSafe: false,
    teams: [],
    segments: false,
    cells: [],
  };
  const writes: unknown[] = [];
  const db = sqlLayer({ dialect: "postgres" }).pipe(
    Layer.provide(
      testLayer({
        intercept: ({ functionId, payload }) => {
          switch (functionId) {
            case "database::beginTransaction": {
              return Effect.succeed({
                transaction: {
                  id: "example",
                  expires_at: "2100-01-01T00:00:00Z",
                },
              });
            }
            case "database::commitTransaction": {
              return Effect.succeed({ committed: true });
            }
            case "database::rollbackTransaction": {
              return Effect.succeed({ rolled_back: true });
            }
            case "database::transactionExecute": {
              const { sql, params } = Schema.decodeUnknownSync(
                Schema.Struct({
                  sql: Schema.String,
                  params: Schema.Array(Schema.Unknown),
                })
              )(payload);
              if (sql.includes("INSERT INTO ledger_intervals")) {
                writes.push(params[1]);
              }
              return Effect.succeed({ affected_rows: 1, returned_rows: [] });
            }
            case "database::transactionQuery": {
              const rows = JSON.stringify(payload).includes("clock_timestamp")
                ? [{ millis: end }]
                : [];
              return Effect.succeed({
                columns: [],
                rows,
                row_count: rows.length,
                truncated: false,
              });
            }
            default: {
              return Effect.die("unexpected database call");
            }
          }
        },
      })
    ),
    Layer.merge(TestClock.layer())
  );
  await Effect.runPromise(
    Effect.gen(function* storeSeals() {
      yield* TestClock.setTime(end);
      yield* seal(prior);
      yield* seal(last);
      for (const invalid of [
        { ...prior, witnessVersion: 1 as const, poolDaySafe: true },
        { ...prior, bucket: end - quarter, poolDaySafe: true },
        { ...last, owner: "first" },
        { ...last, contributors: 3 },
      ]) {
        assert.equal((yield* Effect.flip(seal(invalid))).reason, "invalid");
      }
    }).pipe(Effect.provide(db))
  );
  assert.deepEqual(writes, [JSON.stringify(prior), JSON.stringify(last)]);
});
