// When the next pass over the usage records starts after one that failed.
// live-ledger-pause.ts shows the same with a PostgreSQL that restarts.
import assert from "node:assert/strict";

import {
  Clock,
  Effect,
  Fiber,
  Layer,
  Logger,
  References,
  Stream,
} from "effect";
import { Reactivity } from "effect/reactivity";
import { SqlClient, SqlError, Statement } from "effect/sql";
import { TestClock } from "effect/testing";
import { LeaseLost } from "iii-effect-adapters/generation";
import { PrivateSqlError, privateSql } from "iii-effect-adapters/private-sql";
import { LedgerError, restricted } from "ledger/ingest";
import { test } from "vitest";

import { usageMaintenance } from "../src/team/managed-recovery.ts";
import type { UsageTrouble } from "../src/team/usage-trouble.ts";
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
type Failure = Effect.Error<Pass>;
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
  /** What the writer says is wrong with its records, each time it says so. */
  readonly told: (UsageTrouble | undefined)[];
  /** How writing the refused requests ends. */
  refusals: Pass;
  /** How many refusals got no record since the last pass. */
  lost: number;
  /** What the writer's log says about them. */
  readonly logged: unknown[];
  /** How the close of the oldest quarter ends. */
  certify: Effect.Effect<boolean, Failure>;
}

/** A client whose every statement ends as `execute` says. */
const sqlOver = (execute: () => Answer) =>
  SqlClient.make({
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

/** A tick whose database and passes do what the case says. */
const ticking = async (body: (now: Now) => Effect.Effect<void>) => {
  await Effect.gen(function* runTick() {
    const now: Now = {
      database: answers,
      pass: Effect.succeed(0),
      asked: [],
      passes: [],
      healthy: () => ledger.healthy,
      told: [],
      certify: Effect.succeed(false),
      refusals: Effect.succeed(0),
      lost: 0,
      logged: [],
    };
    const execute = () =>
      Effect.gen(function* answer() {
        now.asked.push(yield* Clock.currentTimeMillis);
        return yield* now.database;
      });
    const sql = yield* sqlOver(execute);
    const outbox = {
      flush: Effect.gen(function* flush() {
        now.passes.push(yield* Clock.currentTimeMillis);
        return yield* now.pass;
      }),
      certify: Effect.suspend(() => now.certify),
      expiredPending: Effect.undefined,
      flushWeeks: Effect.succeed({ delivered: 0, conflict: false }),
      tools: null,
      writeRefusals: Effect.suspend(() => now.refusals),
      lostRefusals: () => {
        const { lost } = now;
        now.lost = 0;
        return lost;
      },
    };
    const { ledger, tick } = usageMaintenance(
      outbox,
      undefined,
      new Set([
        Logger.make(({ fiber, message }) => {
          now.logged.push([
            message,
            fiber.getRef(References.CurrentLogAnnotations),
          ]);
        }),
      ]),
      undefined,
      (trouble) => {
        now.told.push(trouble);
      }
    );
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

const conflict = new LedgerError({ reason: "conflict" });
for (const [name, fault, record, quarter] of [
  ["a refused record", conflict, "usage_record", "usage_quarter"],
  ["an odd attempt", new InvalidAttempt(), "usage_record", "usage_quarter"],
  [
    "a quarter that takes nothing more",
    new LedgerError({ reason: "sealed" }),
    "usage_quarter",
    "usage_quarter",
  ],
  [
    "a refusal of PostgreSQL",
    new PrivateSqlError({ reason: "invalid", outcome: "uncertain" }),
    "usage_database",
    "usage_database",
  ],
  ["a lost lease", new LeaseLost(), undefined, undefined],
] as const) {
  test.each([
    ["delivery", record],
    ["close", quarter],
  ] as const)(
    `${name} at the %s is named by that step, until a pass goes well`,
    async (step, word) => {
      await ticking((now) =>
        Effect.gen(function* nameIt() {
          if (step === "delivery") {
            now.pass = Effect.fail(fault);
          } else {
            now.certify = Effect.fail(fault);
          }
          yield* TestClock.adjust(1000);
          assert.deepEqual([now.healthy(), now.told.at(-1)], [false, word]);
          now.pass = Effect.succeed(0);
          now.certify = Effect.succeed(false);
          yield* TestClock.adjust(5000);
          assert.deepEqual([now.healthy(), now.told.at(-1)], [true, undefined]);
        })
      );
    }
  );
}

test("an outage names nothing, and its end only until the next pass went well", async () => {
  await ticking((now) =>
    Effect.gen(function* outage() {
      now.pass = cutOff;
      now.database = away;
      yield* TestClock.adjust(6000);
      assert.equal(now.told.filter((word) => word !== undefined).length, 0);
      now.database = answers;
      now.pass = Effect.succeed(0);
      yield* TestClock.adjust(250);
      assert.deepEqual([now.healthy(), now.told.at(-1)], [true, undefined]);
    })
  );
});

test("a refusal right after an outage is named at once, although its pass takes long", async () => {
  await ticking((now) =>
    Effect.gen(function* lockedAfterwards() {
      now.pass = cutOff;
      now.database = away;
      yield* TestClock.adjust(9000);
      assert.equal(now.told.at(-1), undefined);
      now.database = answers;
      now.pass = Effect.sleep("12 seconds").pipe(Effect.andThen(cutOff));
      yield* TestClock.adjust(250);
      assert.equal(now.told.at(-1), "usage_database");
      yield* TestClock.adjust("1 minute");
      assert.deepEqual(
        [now.healthy(), now.told.at(-1)],
        [false, "usage_database"]
      );
    })
  );
});

test.each([
  ["a short outage", away],
  ["a slow answer", Effect.never],
])("%s takes back no word that stands", async (_, missed) => {
  await ticking((now) =>
    Effect.gen(function* keepTheWord() {
      now.pass = cutOffInLedger;
      yield* TestClock.adjust(1000);
      const from = now.told.length;
      assert.equal(now.told.at(-1), "usage_database");
      now.database = missed;
      yield* TestClock.adjust(8000);
      now.database = answers;
      yield* TestClock.adjust(20_000);
      assert.ok(now.told.length > from);
      assert.ok(now.told.slice(from).every((word) => word !== undefined));
    })
  );
});

test.each([
  ["refuses the login", Effect.fail(failure("28P01"))],
  ["never answers", Effect.never],
])("a database that %s names nothing", async (_, database) => {
  await ticking((now) =>
    Effect.gen(function* noAnswer() {
      now.pass = cutOff;
      now.database = database;
      yield* TestClock.adjust(20_000);
      assert.ok(now.told.every((word) => word === undefined));
    })
  );
});

test("refusals that cannot be written close the pool only after five passes in a row", async () => {
  await ticking((now) =>
    Effect.gen(function* fiveInARow() {
      const fails: Pass = Effect.fail(
        new PrivateSqlError({ reason: "invalid", outcome: "rolled_back" })
      );
      now.refusals = fails;
      yield* TestClock.adjust(4000);
      assert.equal(now.healthy(), true);
      // One that goes well starts the count anew.
      now.refusals = Effect.succeed(0);
      yield* TestClock.adjust(1000);
      now.refusals = fails;
      yield* TestClock.adjust(4000);
      assert.equal(now.healthy(), true);
      assert.deepEqual(now.told.filter(Boolean), []);
      yield* TestClock.adjust(1000);
      assert.equal(now.healthy(), false);
      assert.equal(now.told.at(-1), "usage_database");
    })
  );
});

test("the log says once a pass how many refusals got no record, also while nothing can be written", async () => {
  await ticking((now) =>
    Effect.gen(function* sayHowMany() {
      now.refusals = Effect.fail(
        new PrivateSqlError({ reason: "invalid", outcome: "rolled_back" })
      );
      // Failing to write alone loses nothing yet.
      yield* TestClock.adjust(1000);
      assert.deepEqual(now.logged, []);
      now.lost = 300;
      yield* TestClock.adjust(1000);
      now.lost = 7;
      yield* TestClock.adjust(2000);
      assert.deepEqual(now.logged, [
        [["denial_record_failed"], { lost: 300 }],
        [["denial_record_failed"], { lost: 7 }],
      ]);
    })
  );
});

test("refusals that come faster than they are written keep nothing else waiting", async () => {
  await ticking((now) =>
    Effect.gen(function* neverEmpty() {
      let writes = 0;
      now.refusals = Effect.sync(() => {
        writes += 1;
        return 64;
      });
      yield* TestClock.adjust(1000);
      assert.equal(now.passes.length, 2);
      assert.equal(writes, 64);
      assert.equal(now.healthy(), true);
    })
  );
});

test("passes that write some refusals before one fails never add up to a fault", async () => {
  await ticking((now) =>
    Effect.gen(function* someEachTime() {
      let writes = 0;
      now.refusals = Effect.suspend(() => {
        writes += 1;
        return writes % 3 === 0
          ? Effect.fail(
              new PrivateSqlError({
                reason: "conflict",
                outcome: "rolled_back",
              })
            )
          : Effect.succeed(64);
      });
      yield* TestClock.adjust(20_000);
      assert.ok(writes > 45, String(writes));
      assert.equal(now.healthy(), true);
    })
  );
});

test.each([
  ["a write that fails twice", 2, 0],
  ["one that never succeeds", Number.POSITIVE_INFINITY, 40],
])(
  "a planned stop with %s ends well and says what is lost",
  async (_what, failures, lost) => {
    const logged: unknown[] = [];
    let left = 40;
    let tries = 0;
    const outbox = {
      certify: Effect.succeed(false),
      expiredPending: Effect.undefined,
      flush: Effect.succeed(0),
      flushWeeks: Effect.succeed({ delivered: 0, conflict: false }),
      lostRefusals: (ending: boolean) => (ending ? left : 0),
      tools: null,
      writeRefusals: Effect.suspend(() => {
        tries += 1;
        if (tries <= failures) {
          return Effect.fail(
            new PrivateSqlError({ reason: "unavailable", outcome: "uncertain" })
          );
        }
        const written = left;
        left = 0;
        return Effect.succeed(written);
      }),
    };
    await Effect.gen(function* stopNow() {
      const { drain } = usageMaintenance(
        outbox,
        undefined,
        new Set([
          Logger.make(({ fiber }) => {
            logged.push(fiber.getRef(References.CurrentLogAnnotations));
          }),
        ])
      );
      const ending = yield* Effect.forkChild(drain);
      yield* TestClock.adjust(2000);
      yield* Fiber.join(ending);
    }).pipe(
      Effect.provideServiceEffect(
        SqlClient.SqlClient,
        sqlOver(() => answers)
      ),
      Effect.provide(Layer.merge(TestClock.layer(), Reactivity.layer)),
      Effect.runPromise
    );
    // Two fail, one writes, and it looks again until nothing is left. Or all five fail.
    assert.equal(tries, 5);
    assert.deepEqual(logged, lost > 0 ? [{ lost }] : []);
  }
);
