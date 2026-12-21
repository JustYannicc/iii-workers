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
import type { Seal } from "ledger/contracts";
import type { Cell } from "ledger/ingest";
import { afterEach, test, vi } from "vitest";

import { openOutbox } from "../src/team/outbox.ts";
import { postgres } from "./team-postgres.ts";
import { directory, start, usage } from "./team-usage-writer.ts";

afterEach(() => {
  vi.unstubAllEnvs();
});

const ticket = () => ({
  id: randomUUID(),
  provider: "lab",
  model: "tiny",
  peakStreams: 1,
});

const setup = Effect.gen(function* clockedWriter() {
  const sql = yield* SqlClient.SqlClient;
  yield* createLeaseTable;
  yield* sql`CREATE SCHEMA fixture`;
  yield* sql`CREATE TABLE fixture.instant (millis bigint)`;
  yield* sql`INSERT INTO fixture.instant VALUES (${start - quarter})`;
  yield* sql`CREATE FUNCTION fixture.clock_timestamp() RETURNS timestamptz
    LANGUAGE sql AS 'SELECT to_timestamp(millis / 1000.0) FROM fixture.instant'`;
  yield* sql`SET search_path TO public, fixture, pg_catalog`;
  const token = yield* acquire("example", randomUUID(), 2 * 86_400_000);
  const writer = yield* openOutbox(token);
  const at = (millis: number) =>
    Effect.andThen(
      sql`UPDATE fixture.instant SET millis=${millis}`,
      TestClock.setTime(millis)
    );
  const begin = (t: ReturnType<typeof ticket>) =>
    writer.begin(t, "blue", t.id, 0, directory);
  return { sql, token, writer, at, begin };
});

const run = async <E>(check: Effect.Effect<void, E, SqlClient.SqlClient>) => {
  vi.stubEnv("LEDGER_ZONE", "UTC");
  await Effect.runPromise(
    check.pipe(Effect.provide(Layer.merge(postgres, TestClock.layer())))
  );
};

test("an admission committed across close covers its own quarter without earning credit", async () => {
  await run(
    Effect.gen(function* crossClose() {
      const { sql, writer, token, at, begin } = yield* setup;
      let bucket = start;
      for (const count of [2, 3]) {
        for (const answer of ["denied", "unknown", "large"] as const) {
          yield* at(bucket + 1000);
          for (let i = 0; i < count; i += 1) {
            const t = ticket();
            yield* fenced(token, begin(t));
            yield* fenced(
              token,
              writer.finish(t.id, "ok", usage, "terminal", t.id)
            );
          }
          const extra = ticket();
          const close = bucket + quarter;
          yield* at(close - 1);
          yield* fenced(token, begin(extra).pipe(Effect.andThen(at(close))));
          yield* fenced(
            token,
            writer.finish(
              extra.id,
              answer === "denied" ? "denied" : "ok",
              answer === "large" ? { ...usage, input: 1_000_000 } : undefined,
              "terminal",
              extra.id
            )
          );
          assert.equal(yield* writer.flush, count + 1);
          assert.equal(yield* writer.certify, true);
          const [row] = yield* sql<{
            certificate: Seal;
            cells: Cell[];
          }>`SELECT certificate,cells FROM ledger_intervals WHERE bucket=${bucket}`;
          assert.ok(row, answer);
          assert.equal(row.certificate.witnessVersion, 1);
          assert.equal(row.certificate.poolSafe, count === 3);
          assert.equal(row.certificate.segments, count === 3);
          assert.deepEqual(row.certificate.teams, count === 3 ? ["blue"] : []);
          assert.equal(
            row.cells[0]?.measuredTokens,
            count * 9 + (answer === "large" ? 1_000_002 : 0)
          );
          bucket = close;
        }
      }
    })
  );
});

test("a rollback still leaves a gap after the next quarter starts", async () => {
  await run(
    Effect.gen(function* rollback() {
      const { sql, writer, token, at, begin } = yield* setup;
      yield* at(start + 1);
      yield* Effect.flip(
        fenced(
          token,
          begin(ticket()).pipe(Effect.andThen(Effect.fail("rollback")))
        )
      );
      yield* at(start + quarter);
      assert.equal(yield* writer.certify, false);
      yield* at(start + 2 * quarter);
      assert.equal(yield* writer.certify, true);
      assert.equal(yield* writer.certify, true);
      assert.deepEqual(
        yield* sql`SELECT bucket::float8 FROM ledger_intervals`,
        [{ bucket: start + quarter }]
      );
    })
  );
});

test("a newly populated cell across close cannot inherit an idle certificate", async () => {
  await run(
    Effect.gen(function* sparse() {
      const { sql, writer, token, at, begin } = yield* setup;
      const t = ticket();
      yield* at(start + quarter - 1);
      yield* fenced(token, begin(t).pipe(Effect.andThen(at(start + quarter))));
      yield* fenced(token, writer.finish(t.id, "denied"));
      assert.equal(yield* writer.flush, 1);
      assert.equal(yield* writer.certify, true);
      const [row] = yield* sql<{
        certificate: Seal;
      }>`SELECT certificate FROM ledger_intervals WHERE bucket=${start}`;
      assert.equal(row?.certificate.segments, false);
      assert.equal(row.certificate.poolSafe, false);
    })
  );
});
