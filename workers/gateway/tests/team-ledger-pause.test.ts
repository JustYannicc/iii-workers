// When the next pass over the usage records starts after one that failed.
// live-ledger-pause.ts shows the same with a PostgreSQL that restarts.
import assert from "node:assert/strict";

import { Clock, Effect, Layer, Stream } from "effect";
import { Reactivity } from "effect/reactivity";
import { SqlClient, SqlError, Statement } from "effect/sql";
import { TestClock } from "effect/testing";
import { LeaseLost } from "iii-effect-adapters/generation";
import { PrivateSqlError, privateSql } from "iii-effect-adapters/private-sql";
import { LedgerError, restricted } from "ledger/ingest";
import { test } from "vitest";

import { usageMaintenance } from "../src/team/managed-recovery.ts";
import { InvalidAttempt } from "../src/team/usage-turn.ts";

const failure = (code: string) =>
  new SqlError.SqlError({
    reason: new SqlError.ConnectionError({
      cause: Object.assign(new Error("made up"), { code }),
      message: "PgConnection: Failed to connect",
      operation: "connect",
    }),
  });
const refused = failure("ECONNREFUSED");
// What outbox.ts makes of an outage, and Ledger inside its own insert.
const cutOff = Effect.fail(refused).pipe(privateSql);
const cutOffInLedger = Effect.fail(refused).pipe(restricted);

type Pass = Parameters<typeof usageMaintenance>[0]["flush"];
type Answer = Effect.Effect<readonly object[], SqlError.SqlError>;
const answers: Answer = Effect.succeed([{ ok: 1 }]);
const away: Answer = Effect.fail(refused);

interface Now {
  /** What the database says when it is asked. */
  database: Answer;
  /** How a pass ends. */
  pass: Pass;
  readonly asked: number[];
  readonly passes: number[];
  readonly healthy: () => boolean;
}

/** A tick whose database and passes do what the case says. */
const ticking = async (body: (now: Now) => Effect.Effect<void>) => {
  await Effect.gen(function* runTick() {
    const now: Now = {
      database: answers,
      pass: Effect.succeed(0),
      asked: [],
      passes: [],
      healthy: () => ledger.healthy,
    };
    const execute = () =>
      Effect.gen(function* answer() {
        now.asked.push(yield* Clock.currentTimeMillis);
        return yield* now.database;
      });
    const sql = yield* SqlClient.make({
      acquirer: Effect.succeed({
        execute,
        executeRaw: execute,
        executeUnprepared: execute,
        executeValues: () => Effect.die("not used"),
        executeValuesUnprepared: () => Effect.die("not used"),
        executeStream: () => Stream.die("not used"),
      }),
      compiler: Statement.makeCompilerSqlite(),
      driver: "pg",
      spanAttributes: [],
    });
    const { ledger, tick } = usageMaintenance({
      flush: Effect.gen(function* flush() {
        now.passes.push(yield* Clock.currentTimeMillis);
        return yield* now.pass;
      }),
      certify: Effect.succeed(false),
      expiredPending: Effect.undefined,
      flushWeeks: Effect.succeed({ delivered: 0, conflict: false }),
      tools: null,
    });
    yield* Effect.forkScoped(
      Effect.provideService(tick, SqlClient.SqlClient, sql)
    );
    yield* TestClock.adjust(0);
    assert.deepEqual([now.healthy(), now.passes], [true, [0]]);
    yield* body(now);
  }).pipe(
    Effect.scoped,
    Effect.provide(Layer.merge(TestClock.layer(), Reactivity.layer)),
    Effect.runPromise
  );
};

for (const [name, cut] of [
  ["between two statements", cutOff],
  ["inside Ledger's insert", cutOffInLedger],
] as const) {
  test(`a pass follows as soon as the database is back, cut off ${name}`, async () => {
    await ticking((now) =>
      Effect.gen(function* comeBack() {
        now.pass = cut;
        now.database = away;
        yield* TestClock.adjust(1000);
        assert.deepEqual([now.healthy(), now.passes], [false, [0, 1000]]);
        // Asked four times a second, and no pass meanwhile.
        yield* TestClock.adjust(1000);
        assert.deepEqual(now.asked, [1000, 1250, 1500, 1750, 2000]);
        assert.deepEqual(now.passes, [0, 1000]);
        now.pass = Effect.succeed(0);
        now.database = answers;
        yield* TestClock.adjust(250);
        assert.deepEqual([now.healthy(), now.passes], [true, [0, 1000, 2250]]);
        yield* TestClock.adjust(1000);
        assert.deepEqual(now.passes, [0, 1000, 2250, 3250]);
      })
    );
  });
}

test("an outage that is over before anybody asks costs no pause", async () => {
  await ticking((now) =>
    Effect.gen(function* overAlready() {
      let cut = true;
      now.pass = Effect.suspend(() => {
        const result = cut ? cutOff : Effect.succeed(0);
        cut = false;
        return result;
      });
      yield* TestClock.adjust(1000);
      assert.deepEqual([now.healthy(), now.passes], [true, [0, 1000, 1000]]);
    })
  );
});

test("another fault gets one more pass, then keeps its five seconds", async () => {
  await ticking((now) =>
    Effect.gen(function* keepFailing() {
      now.pass = cutOff;
      yield* TestClock.adjust(1000);
      assert.deepEqual(now.passes, [0, 1000, 1000]);
      yield* TestClock.adjust(4999);
      assert.equal(now.passes.length, 3);
      yield* TestClock.adjust(1);
      assert.deepEqual(now.passes, [0, 1000, 1000, 6000]);
      yield* TestClock.adjust(5000);
      assert.deepEqual(now.passes, [0, 1000, 1000, 6000, 11_000]);
      assert.equal(now.healthy(), false);
    })
  );
});

for (const fault of [
  new LeaseLost(),
  new InvalidAttempt(),
  new LedgerError({ reason: "conflict" }),
  new PrivateSqlError({ reason: "conflict", outcome: "rolled_back" }),
  new PrivateSqlError({ reason: "invalid", outcome: "uncertain" }),
]) {
  const name = "reason" in fault ? `${fault._tag} ${fault.reason}` : fault._tag;
  test(`${name} is no outage: nobody asks, and it keeps its pause`, async () => {
    await ticking((now) =>
      Effect.gen(function* decided() {
        now.pass = Effect.fail(fault);
        yield* TestClock.adjust(5999);
        assert.deepEqual([now.asked, now.passes], [[], [0, 1000]], fault._tag);
        yield* TestClock.adjust(1);
        assert.deepEqual(now.passes, [0, 1000, 6000], fault._tag);
      })
    );
  });
}

test("a login that is refused is no outage", async () => {
  await ticking((now) =>
    Effect.gen(function* refusedLogin() {
      now.pass = cutOff;
      now.database = Effect.fail(failure("28P01"));
      yield* TestClock.adjust(5999);
      assert.deepEqual([now.asked, now.passes], [[1000], [0, 1000]]);
    })
  );
});

test("a database that stays away is asked less often and gets no pass", async () => {
  await ticking((now) =>
    Effect.gen(function* stayAway() {
      now.pass = cutOff;
      now.database = away;
      yield* TestClock.adjust(16_000);
      const first = now.asked.length;
      assert.ok(first <= 61, `${first} questions in 15 seconds`);
      yield* TestClock.adjust(10_000);
      assert.equal(now.asked.length - first, 10);
      assert.equal(now.passes.length, 2);
      now.pass = Effect.succeed(0);
      now.database = answers;
      yield* TestClock.adjust(2000);
      assert.equal(now.healthy(), true);
    })
  );
});

test("a database too slow for the question still gets its passes", async () => {
  await ticking((now) =>
    Effect.gen(function* staySlow() {
      now.pass = cutOff;
      now.database = Effect.never;
      yield* TestClock.adjust(1000 + 3 * 4750);
      assert.deepEqual(now.passes, [0, 1000, 5750, 10_500, 15_250]);
      now.pass = Effect.succeed(0);
      yield* TestClock.adjust(4750);
      assert.equal(now.healthy(), true);
    })
  );
});

test("a pass that takes the database down each time gets its pause after three", async () => {
  await ticking((now) =>
    Effect.gen(function* takeDown() {
      now.pass = Effect.suspend(() => {
        now.database = Effect.suspend(() => {
          now.database = answers;
          return away;
        });
        return cutOff;
      });
      yield* TestClock.adjust(1000 + 3 * 250);
      assert.deepEqual(now.passes, [0, 1000, 1250, 1500, 1750]);
      yield* TestClock.adjust(4999);
      assert.equal(now.passes.length, 5);
      yield* TestClock.adjust(1);
      assert.equal(now.passes.length, 6);
    })
  );
});
