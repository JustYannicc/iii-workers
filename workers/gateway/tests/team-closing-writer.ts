// A usage writer over a real PostgreSQL whose clock the test sets, and whose
// COMMITs can lose their answer. `start` is its first whole quarter.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import {
  acquire,
  createLeaseTable,
  fenced,
} from "iii-effect-adapters/generation";
import { quarter } from "ledger/contracts";
import { day, initialize } from "ledger/ingest";
import { vi } from "vitest";

import { openOutbox } from "../src/team/outbox.ts";
import { initializeUsageStorage } from "../src/team/usage-storage.ts";
import { postgresWithFaults } from "./team-postgres.ts";
import { directory, start as usual, usage } from "./team-usage-writer.ts";

const setup = (tracking: boolean, start: number) =>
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
export const proves = async <E>(
  proof: (
    fixture: Fixture,
    lose: (nth: number) => void
  ) => Effect.Effect<void, E, SqlClient.SqlClient>,
  tracking = true,
  start = usual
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
    setup(tracking, start).pipe(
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
