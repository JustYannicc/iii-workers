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
      assert.equal(writer.lostRefusals(), 0);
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
      assert.deepEqual([writer.lostRefusals(), writer.lostRefusals()], [1, 0]);
      yield* at(start + quarter);
      assert.equal(yield* writer.certify, true);
      assert.equal(yield* cursor, start + quarter);
      assert.deepEqual(yield* seals, []);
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
      assert.equal(writer.lostRefusals(), 40);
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
      Effect.map((delivery): RefusedRow => ({ caller: "one", delivery }))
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
  assert.equal(batch.add(first), true);
  assert.equal(batch.add(second), true);
  for (let n = 2; n < 4096; n += 1) {
    assert.equal(batch.add(third), true);
  }
  assert.deepEqual(lost, []);
  assert.equal(batch.add({ ...third }), false);
  assert.deepEqual(lost, [start + quarter]);
  assert.equal(batch.add({ ...third }), false);
  assert.deepEqual(lost, [start + quarter, start]);
  assert.deepEqual(
    [start, start + quarter].map((bucket) => waiting.get(bucket)),
    [0, 0]
  );
});
