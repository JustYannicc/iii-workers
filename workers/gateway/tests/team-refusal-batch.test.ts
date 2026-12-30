// Refused requests are written together, later, and still count exactly where
// and when they happened.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { takeOver } from "iii-effect-adapters/generation";
import { quarter } from "ledger/contracts";
import { day } from "ledger/ingest";
import { afterEach, test, vi } from "vitest";

import { openOutbox } from "../src/team/outbox.ts";
import { refusalBatch } from "../src/team/refusal-batch.ts";
import type { RefusedRow } from "../src/team/refusal-batch.ts";
import { completed, provisional } from "../src/team/usage-turn.ts";
import { proves } from "./team-closing-writer.ts";
import { start } from "./team-usage-writer.ts";

afterEach(() => {
  vi.unstubAllEnvs();
});

const target = { model: "tiny", provider: "lab" };
const denied = { caller: "one", denied: true, target, team: "blue", waitMs: 5 };
const full = { ...denied, denied: false };

const attempts = SqlClient.SqlClient.use(
  (sql) => sql<{
    bucket: number;
    status: string;
    count: number;
  }>`SELECT bucket::float8, turn->>'status' AS status, count(*)::float8 AS count
    FROM ledger_attempts GROUP BY 1, 2 ORDER BY 1, 2`
);

test.each([
  ["an ordinary quarter", Date.UTC(2026, 0, 1, 14, 45)],
  ["the last quarter of a day", Date.UTC(2026, 0, 1, 23, 45)],
  ["the last quarter of a week", Date.UTC(2026, 0, 4, 23, 45)],
  ["the last quarter of a year", Date.UTC(2026, 11, 31, 23, 45)],
])(
  "%s is sealed only with the refusals of its last moment",
  async (_when, bucket) => {
    await proves(
      ({ writer, at, answers, cursor, seals }) =>
        Effect.gen(function* lastMoment() {
          yield* at(bucket + 60_000);
          yield* answers;
          yield* at(bucket + quarter - 1);
          yield* writer.refuse(denied);
          yield* writer.refuse(full);
          yield* at(bucket + quarter + 1000);
          // The quarter is over, but two of its requests are not written yet.
          assert.equal(yield* writer.certify, false);
          assert.equal(yield* cursor, bucket);
          assert.equal(yield* writer.writeRefusals, 2);
          assert.equal(yield* writer.flush, 2);
          assert.equal(yield* writer.certify, true);
          assert.deepEqual(yield* attempts, [
            { bucket, count: 1, status: "denied" },
            { bucket, count: 1, status: "failed" },
            { bucket, count: 3, status: "ok" },
          ]);
          const rows = yield* seals;
          assert.deepEqual(
            rows.map((row) => row.bucket),
            [bucket]
          );
        }),
      true,
      bucket
    );
  }
);

test("a late refusal neither breaks nor reopens a sealed quarter", async () => {
  await proves(({ sql, writer, at, answers }) =>
    Effect.gen(function* comesLate() {
      yield* at(start + 1000);
      yield* answers;
      yield* at(start + quarter);
      assert.equal(yield* writer.certify, true);
      const sealed = yield* sql`SELECT * FROM ledger_intervals`;
      // This machine's clock jumps back into the quarter that is closed.
      yield* TestClock.setTime(start + quarter - 1);
      yield* writer.refuse(denied);
      yield* at(start + quarter + 1000);
      assert.equal(yield* writer.writeRefusals, 1);
      yield* writer.flush;
      assert.deepEqual(yield* sql`SELECT * FROM ledger_intervals`, sealed);
      assert.deepEqual((yield* attempts).at(-1), {
        bucket: start + quarter,
        count: 1,
        status: "denied",
      });
    })
  );
});

test("a COMMIT whose answer got lost writes nothing twice, and the quarter keeps its seal", async () => {
  await proves(({ writer, at, answers, seals }, lose) =>
    Effect.gen(function* lostAnswer() {
      yield* at(start + 1000);
      yield* answers;
      yield* Effect.all(
        Array.from({ length: 70 }, () => writer.refuse(denied))
      );
      lose(1);
      yield* Effect.flip(writer.writeRefusals);
      assert.equal(writer.lostRefusals(false), 0);
      assert.equal(yield* writer.writeRefusals, 64);
      assert.equal(yield* writer.writeRefusals, 6);
      assert.equal(yield* writer.writeRefusals, 0);
      assert.equal(yield* writer.flush, 64);
      assert.equal(yield* writer.flush, 6);
      yield* at(start + quarter);
      assert.equal(yield* writer.certify, true);
      assert.deepEqual(yield* attempts, [
        { bucket: start, count: 70, status: "denied" },
        { bucket: start, count: 3, status: "ok" },
      ]);
      assert.equal((yield* seals).length, 1);
    })
  );
});

test("a refusal nobody can attribute leaves its quarter without a seal", async () => {
  await proves(({ writer, at, answers, cursor, seals }) =>
    Effect.gen(function* unknownModel() {
      yield* at(start + 1000);
      yield* answers;
      yield* writer.refuse({ ...denied, target: undefined });
      assert.equal(writer.lostRefusals(false), 1);
      assert.equal(writer.lostRefusals(false), 0);
      yield* at(start + quarter);
      assert.equal(yield* writer.certify, true);
      assert.equal(yield* cursor, start + quarter);
      assert.deepEqual(yield* seals, []);
    })
  );
});

test("a model this caller does not have is missing in no quarter, but in the count", async () => {
  await proves(({ writer, at, answers, seals }) =>
    Effect.gen(function* noSuchModel() {
      yield* at(start + 1000);
      yield* answers;
      yield* writer.refuse({ ...denied, target: "no_model" });
      assert.equal(writer.lostRefusals(false), 1);
      yield* at(start + quarter);
      assert.equal(yield* writer.certify, true);
      assert.equal((yield* seals).length, 1);
    })
  );
});

// A quarter that can take no more, although refusals of it still wait. That is
// final, so waiting for it would hold up everything after it.
test.each([
  [
    "sealed",
    (sql: SqlClient.SqlClient) =>
      sql`INSERT INTO ledger_intervals VALUES (${start},'{}','[]')`,
  ],
  [
    "lost",
    (sql: SqlClient.SqlClient) =>
      Effect.andThen(
        sql`INSERT INTO gateway_usage_ranges(generation,first_bucket,through_bucket,opening)
          VALUES (1,${start},${start},false)`,
        sql`INSERT INTO ledger_usage_losses(bucket,generation,opening)
          VALUES (${start},1,false)`
      ),
  ],
])(
  "a quarter %s under the writer's feet loses its refusals, counted, and holds up nobody",
  async (_what, close) => {
    await proves(({ sql, writer, at }) =>
      Effect.gen(function* closedUnderneath() {
        yield* at(start + quarter - 1);
        for (let n = 0; n < 70; n += 1) {
          yield* writer.refuse(denied);
        }
        yield* at(start + quarter + 1);
        yield* writer.refuse(denied);
        yield* writer.refuse(full);
        yield* close(sql);
        assert.equal(yield* writer.writeRefusals, 64);
        assert.equal(yield* writer.writeRefusals, 6);
        assert.equal(yield* writer.writeRefusals, 2);
        assert.equal(yield* writer.writeRefusals, 0);
        assert.equal(writer.lostRefusals(false), 70);
        assert.equal(yield* writer.flush, 2);
        assert.deepEqual(yield* attempts, [
          { bucket: start + quarter, count: 1, status: "denied" },
          { bucket: start + quarter, count: 1, status: "failed" },
        ]);
      })
    );
  }
);

test("only those of a batch that the quarter does not take are lost, and it gets no seal", async () => {
  await proves(({ sql, writer, at, answers, cursor, seals }) =>
    Effect.gen(function* someRefused() {
      yield* at(start + 1000);
      yield* answers;
      yield* sql`CREATE SEQUENCE fixture.nth`;
      yield* sql`CREATE FUNCTION fixture.every_fourth() RETURNS trigger LANGUAGE plpgsql AS
        'BEGIN IF nextval(\'\'fixture.nth\'\') % 4 = 0 THEN RETURN NULL; END IF; RETURN NEW; END'`;
      yield* sql`CREATE TRIGGER every_fourth BEFORE INSERT ON gateway_usage_admissions
        FOR EACH ROW EXECUTE FUNCTION fixture.every_fourth()`;
      for (let n = 0; n < 64; n += 1) {
        yield* writer.refuse(denied);
      }
      assert.equal(yield* writer.writeRefusals, 64);
      assert.equal(yield* writer.writeRefusals, 0);
      assert.equal(writer.lostRefusals(false), 16);
      assert.equal(yield* writer.flush, 48);
      yield* at(start + quarter);
      assert.equal(yield* writer.certify, true);
      assert.equal(yield* cursor, start + quarter);
      assert.deepEqual(yield* seals, []);
      assert.deepEqual(yield* attempts, [
        { bucket: start, count: 48, status: "denied" },
        { bucket: start, count: 3, status: "ok" },
      ]);
    })
  );
});

test("the quarter in which a new writer started is settled only with the refusals of its last moment", async () => {
  await proves(({ sql, token, at }) =>
    Effect.gen(function* openingQuarter() {
      yield* at(start + 1000);
      yield* sql`UPDATE pool_leases SET expires_at=to_timestamp(0)`;
      const next = yield* openOutbox(
        yield* takeOver(token, randomUUID(), 4 * day)
      );
      yield* at(start + quarter - 1);
      yield* next.refuse(denied);
      yield* at(start + quarter + 1000);
      const settled = sql<{ done: boolean }>`SELECT finalized_at IS NOT NULL
        AS done FROM gateway_usage_ranges WHERE opening`;
      yield* next.certify;
      assert.deepEqual(yield* settled, [{ done: false }]);
      assert.equal(yield* next.writeRefusals, 1);
      yield* next.flush;
      yield* next.certify;
      assert.deepEqual(yield* settled, [{ done: true }]);
      assert.equal(next.lostRefusals(false), 0);
      assert.deepEqual(yield* attempts, [
        { bucket: start, count: 1, status: "denied" },
      ]);
    })
  );
});

test("with this machine's clock ahead a refusal waits until its quarter has begun", async () => {
  await proves(({ writer, at }) =>
    Effect.gen(function* aheadOfTime() {
      yield* at(start + quarter - 500);
      yield* TestClock.setTime(start + quarter + 100);
      yield* writer.refuse(denied);
      assert.equal(yield* writer.writeRefusals, 0);
      assert.equal(writer.lostRefusals(false), 0);
      yield* at(start + quarter + 700);
      assert.equal(yield* writer.writeRefusals, 1);
      yield* writer.flush;
      assert.deepEqual(yield* attempts, [
        { bucket: start + quarter, count: 1, status: "denied" },
      ]);
    })
  );
});

test.each([
  ["in the middle of a quarter costs nothing", quarter / 2, 1],
  ["leaves a refusal near its end without a sure quarter", quarter - 1000, 0],
])("a clock that is off %s", async (_what, moment, sealed) => {
  await proves(({ writer, at, answers, seals }) =>
    Effect.gen(function* clockIsOff() {
      yield* at(start + 1000);
      yield* answers;
      // Behind the database's clock by more than the second that is allowed.
      yield* at(start + moment + 1500);
      yield* TestClock.setTime(start + moment);
      yield* writer.refuse(denied);
      yield* writer.writeRefusals;
      yield* at(start + quarter + 2000);
      yield* writer.writeRefusals;
      yield* writer.flush;
      yield* writer.certify;
      assert.equal((yield* seals).length, sealed);
    })
  );
});

test("a writer that dies with a refusal in memory leaves that quarter without a seal for good", async () => {
  await proves(({ sql, token, writer, at, answers, seals }) =>
    Effect.gen(function* diesWithOne() {
      yield* at(start + 1000);
      yield* answers;
      yield* writer.refuse(denied);
      yield* sql`UPDATE pool_leases SET expires_at=to_timestamp(0)`;
      const next = yield* openOutbox(
        yield* takeOver(token, randomUUID(), 4 * day)
      );
      yield* at(start + 2 * quarter);
      for (let pass = 0; pass < 4; pass += 1) {
        yield* next.flush;
        yield* next.certify;
      }
      const sealed = yield* seals;
      assert.ok(sealed.every(({ bucket }) => bucket !== start));
      const lost = yield* sql`SELECT bucket::float8 FROM ledger_usage_losses`;
      assert.deepEqual(lost, [{ bucket: start }]);
    })
  );
});

test("with all accounts full every refusal is in the records, exactly once", async () => {
  await proves(({ sql, writer, at }) =>
    Effect.gen(function* allFull() {
      const agents = 50;
      const seconds = 20;
      for (let second = 1; second <= seconds; second += 1) {
        yield* at(start + second * 1000);
        yield* Effect.all(
          Array.from({ length: agents }, () => writer.refuse(denied))
        );
        assert.equal(yield* writer.writeRefusals, agents);
        yield* writer.flush;
      }
      assert.deepEqual(yield* sql`SELECT * FROM gateway_outbox`, []);
      assert.deepEqual(yield* attempts, [
        { bucket: start, count: agents * seconds, status: "denied" },
      ]);
    })
  );
});

test("what is written and what is said to be lost make up every refusal", async () => {
  await proves(({ writer, at }) =>
    Effect.gen(function* tooManyWait() {
      yield* at(start + 1000);
      const sent = 4096 + 40;
      for (let n = 0; n < sent; n += 1) {
        yield* writer.refuse(n < 30 ? full : denied);
      }
      assert.equal(writer.lostRefusals(false), 40);
      let written = 0;
      for (;;) {
        const now = yield* writer.writeRefusals;
        if (now === 0) {
          break;
        }
        written += now;
        yield* writer.flush;
      }
      assert.equal(written, sent - 40);
      assert.deepEqual(yield* attempts, [
        { bucket: start, count: written, status: "denied" },
      ]);
    })
  );
});

// What is lost when nothing gets through.
const row = async (status: "denied" | "failed", bucket: number) =>
  await Effect.runPromise(
    provisional(
      { ...target, id: randomUUID(), peakStreams: 0 },
      "blue",
      bucket,
      0
    ).pipe(
      Effect.flatMap((delivery) =>
        completed(delivery, status, true, "never_dispatched")
      ),
      Effect.map((delivery): RefusedRow => ({
        at: bucket,
        caller: "one",
        delivery,
      }))
    )
  );

test("beyond 4,096 the oldest for a full pool go first, and no quarter with a loss claims to be complete", async () => {
  const lost: number[] = [];
  const waiting = new Map<number, number>();
  const change = (bucket: number, by: number) => {
    waiting.set(bucket, (waiting.get(bucket) ?? 0) + by);
  };
  const batch = refusalBatch({
    arrived: (bucket) => {
      change(bucket, -1);
    },
    expect: ({ bucket }) => {
      change(bucket, 1);
    },
    lose: (bucket) => {
      lost.push(bucket);
    },
    openFrom: (bucket) => bucket,
  });
  const first = await row("denied", start);
  const second = await row("failed", start + quarter);
  const third = await row("denied", start + 2 * quarter);
  batch.add(first);
  batch.add(second);
  for (let n = 2; n < 4096; n += 1) {
    batch.add({ ...third });
  }
  assert.equal(batch.next(), start);
  assert.equal(batch.lost(false), 0);
  batch.add({ ...third });
  assert.deepEqual(lost, [start + quarter]);
  batch.add({ ...third });
  assert.deepEqual(lost, [start + quarter, start]);
  assert.equal(batch.lost(false), 2);
  assert.equal(batch.next(), start + 2 * quarter);
  assert.deepEqual(
    [start, start + quarter].map((bucket) => waiting.get(bucket)),
    [0, 0]
  );
  // Those just being written are not dropped: they may get their record.
  const writing = batch.of(start + 2 * quarter);
  for (let n = 0; n < 64; n += 1) {
    batch.add({ ...third });
  }
  assert.equal(batch.lost(false), 64);
  batch.done(writing);
  for (let n = 0; n < 64; n += 1) {
    batch.add({ ...third });
  }
  assert.equal(batch.lost(false), 0);
  // At the very end whatever still waits is lost too.
  assert.equal(batch.lost(true), 4096);
  assert.equal(batch.next(), undefined);
});
