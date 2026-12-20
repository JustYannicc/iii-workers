import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Effect, Layer, Schema } from "effect";
import { TestClock } from "effect/testing";
import { testLayer } from "iii-effect";
import { layer as sqlLayer } from "iii-effect-adapters/sql-client";
import { quarter, Seal } from "ledger/contracts";
import { day, seal } from "ledger/ingest";
import { afterEach, test, vi } from "vitest";

import { coverage } from "../src/team/usage-coverage.ts";
import { provisional } from "../src/team/usage-turn.ts";

const directory = { directoryRevision: 1, directoryHistory: "a".repeat(64) };
const hour = 4 * quarter;
const start = Date.UTC(2026, 0, 1);
const end = start + day;
const strict = Schema.decodeUnknownSync(Seal, { onExcessProperty: "error" });
afterEach(() => {
  vi.unstubAllEnvs();
});

// Only the database clock is simulated. Run the writer's confirmation and
// freeze paths, including the case where sealing trails the clock by a day.
const writer = (first = start, zone = "UTC") => {
  vi.stubEnv("LEDGER_ZONE", zone);
  const history = coverage(first);
  let millis = first;
  const db = sqlLayer({ dialect: "postgres" }).pipe(
    Layer.provide(
      testLayer({
        intercept: ({ functionId, payload }) => {
          assert.equal(functionId, "database::query");
          assert.match(JSON.stringify(payload), /clock_timestamp/u);
          return Effect.succeed({
            columns: [{ name: "millis", type: "float8" }],
            rows: [{ millis }],
            row_count: 1,
            truncated: false,
          });
        },
      })
    )
  );
  const add = async (bucket: number, owner: string, evidence = directory) => {
    millis = bucket + 1000;
    const delivery = Effect.runSync(
      provisional(
        {
          id: randomUUID(),
          provider: "lab",
          model: "small",
          peakStreams: 1,
        },
        "alpha",
        bucket,
        0
      )
    );
    await Effect.runPromise(
      history.reserve(delivery, owner, evidence).pipe(Effect.provide(db))
    );
  };
  const close = (to = end) => {
    history.observe(to);
    while (history.next < to - quarter) {
      const earlier = history.candidate();
      assert.ok(earlier);
      assert.ok(!Object.hasOwn(earlier.certificate, "poolDaySafe"));
      history.advance(true);
    }
    const last = history.candidate();
    assert.ok(last);
    assert.deepEqual(history.candidate(), last);
    history.advance(true);
    return strict(last.certificate);
  };
  return { history, add, close };
};

test("two people across quarters never qualify and no witnesses escape", async () => {
  const pool = writer();
  await pool.add(start, "first");
  await pool.add(start + quarter, "second");
  await pool.add(end - quarter, "first");
  assert.deepEqual(pool.close(), {
    bucket: end - quarter,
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
  "directory change %# withholds before and after reaching three",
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
    assert.equal(qualified.close().poolDaySafe, false);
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

test("Ledger binds only the final boolean and preserves legacy seals", async () => {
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
        { ...prior, poolDaySafe: true },
        { ...last, owner: "first" },
        { ...last, contributors: 3 },
      ]) {
        assert.equal((yield* Effect.flip(seal(invalid))).reason, "invalid");
      }
    }).pipe(Effect.provide(db))
  );
  assert.deepEqual(writes, [JSON.stringify(prior), JSON.stringify(last)]);
});
