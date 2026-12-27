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
import { quarter } from "ledger/contracts";
import { day, initialize } from "ledger/ingest";
import { afterEach, test, vi } from "vitest";

import { openOutbox } from "../src/team/outbox.ts";
import { initializeUsageStorage } from "../src/team/usage-storage.ts";
import { postgresWithFaults } from "./team-postgres.ts";
import { directory, start, usage } from "./team-usage-writer.ts";

afterEach(() => {
  vi.unstubAllEnvs();
});

const setup = (tracking: boolean) =>
  Effect.gen(function* closingWriter() {
    const sql = yield* SqlClient.SqlClient;
    yield* createLeaseTable;
    yield* sql`CREATE SCHEMA fixture`;
    yield* sql`CREATE TABLE fixture.instant (millis bigint)`;
    yield* sql`INSERT INTO fixture.instant VALUES (${start - quarter})`;
    yield* sql`CREATE FUNCTION fixture.clock_timestamp() RETURNS timestamptz
      LANGUAGE sql AS 'SELECT to_timestamp(millis / 1000.0) FROM fixture.instant'`;
    yield* sql`SET search_path TO public, fixture, pg_catalog`;
    const at = (millis: number) =>
      Effect.andThen(
        sql`UPDATE fixture.instant SET millis=${millis}`,
        TestClock.setTime(millis)
      );
    yield* at(start - quarter);
    yield* initialize;
    if (tracking) {
      yield* initializeUsageStorage;
    }
    const token = yield* acquire("example", randomUUID(), 4 * day);
    const writer = yield* openOutbox(token);
    // Three people answered, so the quarter earns a certificate for the pool.
    const answers = Effect.gen(function* answerThree() {
      for (let i = 0; i < 3; i += 1) {
        const id = randomUUID();
        const ticket = { id, provider: "lab", model: "tiny", peakStreams: 1 };
        yield* fenced(token, writer.begin(ticket, "blue", id, 0, directory));
        yield* fenced(token, writer.finish(id, "ok", usage, "terminal", id));
      }
      assert.equal(yield* writer.flush, 3);
    });
    const cursor = sql<{
      next: number;
    }>`SELECT next_bucket::float8 AS next FROM gateway_usage_progress`.pipe(
      Effect.map(([row]) => row?.next)
    );
    const seals = sql<{
      bucket: number;
      day: boolean | null;
    }>`SELECT bucket::float8, (certificate->>'poolDaySafe')::boolean AS day
      FROM ledger_intervals ORDER BY bucket`;
    return { sql, token, writer, at, answers, cursor, seals };
  });

type Fixture = Effect.Success<ReturnType<typeof setup>>;

// `lose(n)` cuts the line right after PostgreSQL ran the nth COMMIT from now.
const proves = async <E>(
  proof: (
    fixture: Fixture,
    lose: (nth: number) => void
  ) => Effect.Effect<void, E, SqlClient.SqlClient>,
  tracking = true
) => {
  vi.stubEnv("LEDGER_ZONE", "UTC");
  let left = 0;
  const database = postgresWithFaults({
    loseCommit: () => {
      left = Math.max(-1, left - 1);
      return left === 0;
    },
  });
  await Effect.runPromise(
    setup(tracking).pipe(
      Effect.flatMap((fixture) =>
        proof(fixture, (nth) => {
          left = nth;
        })
      ),
      Effect.provide(Layer.merge(database, TestClock.layer()))
    )
  );
  assert.ok(left <= 0, "every answer meant to be lost was lost");
};

const moveCursor = (next: number, generation = 1) =>
  SqlClient.SqlClient.use(
    (sql) =>
      sql`UPDATE gateway_usage_progress SET next_bucket=${next}, generation=${generation}`
  );

// A pass settles lost ranges in one transaction and closes in the next.
const closing = 2;

test("a sealed quarter whose COMMIT lost its answer is found and stays sealed for its day", async () => {
  await proves(({ sql, writer, at, answers, cursor, seals }, lose) =>
    Effect.gen(function* sealedOnce() {
      for (let i = 0; i < 96; i += 1) {
        const bucket = start + i * quarter;
        if (i === 40) {
          yield* at(bucket + 1000);
          yield* answers;
        }
        yield* at(bucket + quarter);
        if (i === 40 || i === 95) {
          lose(closing);
          yield* Effect.flip(writer.certify);
          assert.equal(yield* cursor, bucket + quarter);
          const saved = yield* sql`SELECT * FROM ledger_intervals ORDER BY 1`;
          assert.equal(yield* writer.certify, true);
          assert.deepEqual(
            yield* sql`SELECT * FROM ledger_intervals ORDER BY 1`,
            saved
          );
          assert.equal(yield* cursor, bucket + quarter);
        } else {
          assert.equal(yield* writer.certify, true);
        }
        assert.equal(yield* writer.certify, false);
      }
      const rows = yield* seals;
      assert.deepEqual(
        rows.map(({ bucket }) => bucket),
        Array.from({ length: 96 }, (_, i) => start + i * quarter)
      );
      assert.equal(rows.at(-1)?.day, true);
    })
  );
});

test.each([
  ["", false],
  [" even if a certificate turns up", true],
])("a quarter that was passed over stays a gap%s", async (_, stray) => {
  await proves(({ sql, token, writer, at, answers, cursor, seals }, lose) =>
    Effect.gen(function* gap() {
      const lost = start + 10 * quarter;
      for (let i = 0; i < 96; i += 1) {
        const bucket = start + i * quarter;
        if (i === 40) {
          yield* at(bucket + 1000);
          yield* answers;
        }
        if (bucket === lost) {
          // An admission that rolled back leaves its quarter uncertified.
          yield* at(bucket + 1);
          const id = randomUUID();
          const ticket = { id, provider: "lab", model: "tiny", peakStreams: 1 };
          yield* Effect.flip(
            fenced(
              token,
              Effect.andThen(
                writer.begin(ticket, "blue", id, 0, directory),
                Effect.fail("rollback")
              )
            )
          );
          yield* at(bucket + quarter);
          assert.equal(yield* writer.certify, false);
          yield* at(bucket + quarter + 1000);
          lose(closing);
          yield* Effect.flip(writer.certify);
          assert.deepEqual(
            yield* sql`SELECT 1 FROM ledger_intervals WHERE bucket=${lost}`,
            []
          );
          assert.equal(yield* cursor, lost + quarter);
          if (stray) {
            yield* sql`INSERT INTO ledger_intervals
              SELECT ${lost}, certificate, cells FROM ledger_intervals LIMIT 1`;
          }
        }
        yield* at(Math.max(bucket + quarter, lost + quarter + 1000));
        assert.equal(yield* writer.certify, true);
      }
      const rows = yield* seals;
      assert.equal(
        rows.some(({ bucket }) => bucket === lost),
        stray
      );
      assert.equal(rows.length, stray ? 96 : 95);
      assert.equal(rows.at(-1)?.day, false);
    })
  );
});

test("a COMMIT that PostgreSQL refused is judged anew", async () => {
  await proves(({ sql, writer, at, answers, cursor, seals }) =>
    Effect.gen(function* refused() {
      yield* at(start + 1000);
      yield* answers;
      yield* sql`CREATE FUNCTION refuse() RETURNS trigger LANGUAGE plpgsql AS
        'BEGIN RAISE EXCEPTION ''refused''; END'`;
      yield* sql`CREATE CONSTRAINT TRIGGER refuse AFTER UPDATE ON gateway_usage_progress
        DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION refuse()`;
      yield* at(start + quarter);
      yield* Effect.flip(writer.certify);
      assert.deepEqual([yield* cursor, yield* seals], [start, []]);
      yield* sql`DROP TRIGGER refuse ON gateway_usage_progress`;
      assert.equal(yield* writer.certify, true);
      assert.equal(yield* cursor, start + quarter);
      assert.equal((yield* seals).length, 1);
      assert.equal(yield* writer.certify, false);
    })
  );
});

test("the answer about a lost answer can get lost too", async () => {
  await proves(({ writer, at, cursor, seals }, lose) =>
    Effect.gen(function* lostTwice() {
      yield* at(start + 2 * quarter);
      for (let i = 0; i < 3; i += 1) {
        lose(closing);
        yield* Effect.flip(writer.certify);
        assert.equal(yield* cursor, start + quarter);
      }
      assert.equal(yield* writer.certify, true);
      assert.equal(yield* cursor, start + quarter);
      assert.equal(yield* writer.certify, true);
      assert.equal(yield* writer.certify, false);
      assert.equal(yield* cursor, start + 2 * quarter);
      assert.equal((yield* seals).length, 2);
    })
  );
});

test("only this writer's own lost close explains a cursor that has moved", async () => {
  await proves(({ writer, at, cursor, seals }, lose) =>
    Effect.gen(function* foreign() {
      yield* at(start + 4 * quarter);
      // Nobody lost an answer.
      yield* moveCursor(start + quarter);
      yield* Effect.flip(writer.certify);
      yield* moveCursor(start);
      lose(closing);
      yield* Effect.flip(writer.certify);
      const saved = yield* seals;
      for (const [next, generation] of [
        [start + 2 * quarter, 1],
        [start + quarter, 2],
        [start, 2],
      ] as const) {
        yield* moveCursor(next, generation);
        yield* Effect.flip(writer.certify);
        assert.equal(yield* cursor, next);
        assert.deepEqual(yield* seals, saved);
      }
      yield* moveCursor(start + quarter);
      assert.equal(yield* writer.certify, true);
      // That answer explains one close, not the next one.
      yield* moveCursor(start + 2 * quarter);
      yield* Effect.flip(writer.certify);
      assert.deepEqual(yield* seals, saved);
    })
  );
});

test("a certificate that is gone counts as a gap", async () => {
  await proves(({ sql, writer, at, answers, seals }, lose) =>
    Effect.gen(function* missing() {
      yield* at(start + quarter);
      lose(closing);
      yield* Effect.flip(writer.certify);
      yield* sql`DELETE FROM ledger_intervals`;
      assert.equal(yield* writer.certify, true);
      for (let i = 1; i < 96; i += 1) {
        if (i === 40) {
          yield* at(start + i * quarter + 1000);
          yield* answers;
        }
        yield* at(start + (i + 1) * quarter);
        assert.equal(yield* writer.certify, true);
      }
      const rows = yield* seals;
      assert.equal(rows.length, 95);
      assert.equal(rows.at(-1)?.day, false);
    })
  );
});

test("a successor starts after a lost answer, and the old writer finds nothing", async () => {
  await proves(({ writer, token, at, cursor, seals }, lose) =>
    Effect.gen(function* takeOver() {
      yield* at(start + quarter);
      lose(closing);
      yield* Effect.flip(writer.certify);
      yield* release(token);
      const next = yield* openOutbox(
        yield* acquire("example", randomUUID(), 4 * day)
      );
      assert.equal((yield* Effect.flip(writer.certify))._tag, "LeaseLost");
      yield* at(start + 3 * quarter);
      assert.equal(yield* next.certify, true);
      assert.equal(yield* cursor, start + 3 * quarter);
      assert.deepEqual(
        (yield* seals).map(({ bucket }) => bucket),
        [start, start + 2 * quarter]
      );
    })
  );
});

test("without restart tracking the same seal is simply made again", async () => {
  await proves(
    ({ writer, at, answers, seals }, lose) =>
      Effect.gen(function* untracked() {
        assert.equal(writer.restartTracking, false);
        yield* at(start + 1000);
        yield* answers;
        yield* at(start + 2 * quarter);
        lose(1);
        yield* Effect.flip(writer.certify);
        const saved = yield* seals;
        assert.equal(saved.length, 1);
        assert.equal(yield* writer.certify, true);
        assert.deepEqual(yield* seals, saved);
        assert.equal(yield* writer.certify, true);
        assert.equal((yield* seals).length, 2);
      }),
    false
  );
});
