// SqlClient against the node:sqlite stand-in of the `database` worker: what the client sends, how
// its transactions end, and Effect's SQL modules on top of it, with no engine.
import assert from "node:assert/strict";

import {
  Deferred,
  Duration,
  Effect,
  Fiber,
  Layer,
  Schedule,
  Schema,
} from "effect";
import { PersistedQueue, Persistence } from "effect/persistence";
import { Reactivity } from "effect/reactivity";
import { Model } from "effect/schema";
import { Migrator, SqlClient, SqlModel, SqlSchema } from "effect/sql";
import type { SqlError } from "effect/sql";
import { TestClock } from "effect/testing";
import { CallFailed, implement, serve } from "iii-effect";
import type { IIIWorker, TestLayerOptions } from "iii-effect";
import { test } from "vitest";

import * as Database from "../src/database.ts";
import * as Sql from "../src/sql-client.ts";
import { databaseInMemory, refuse } from "./support/database.ts";
import { loseAnswer } from "./support/lost-answer.ts";
import { advanceUntil, testWorker } from "./support/test-worker.ts";

const setup = (
  options: Sql.Options = {},
  intercept?: TestLayerOptions["intercept"]
) => {
  const database = databaseInMemory();
  const live = Layer.merge(Sql.layer(options), database.layer).pipe(
    Layer.provideMerge(testWorker(intercept === undefined ? {} : { intercept }))
  );
  const run = async <A, E>(
    effect: Effect.Effect<A, E, SqlClient.SqlClient | IIIWorker>
  ) => await Effect.runPromise(Effect.provide(effect, live));
  const ids = () => database.calls.map((call) => call.id);
  return { ...database, ids, run };
};

const count = (table: string) =>
  Effect.gen(function* countRows() {
    const sql = yield* SqlClient.SqlClient;
    const [row] = yield* sql<{
      n: number;
    }>`SELECT count(*) AS n FROM ${sql(table)}`;
    return row?.n;
  });

const reasonOf = (error: SqlError.SqlError) => ({
  cause:
    error.reason.cause instanceof CallFailed
      ? error.reason.cause.functionId
      : undefined,
  tag: error.reason._tag,
});

test("the template tag compiles to the SQL and parameters the worker binds", async () => {
  const { calls, run } = setup();
  await run(
    Effect.gen(function* compile() {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE people (name TEXT, born TEXT, big TEXT, photo BLOB)`;
      yield* sql`INSERT INTO people ${sql.insert({
        big: 2n ** 60n,
        born: new Date(0),
        name: "ada",
        photo: new Uint8Array([1, 2]),
      })}`;
      yield* sql`SELECT name FROM people WHERE name IN ${sql.in(["ada", "grace"])} AND big = ${"x"}`;
    })
  );
  assert.deepEqual(
    calls.map(({ id, input }) => [id, input.sql, input.params]),
    [
      [
        "database::execute",
        "CREATE TABLE people (name TEXT, born TEXT, big TEXT, photo BLOB)",
        [],
      ],
      [
        "database::execute",
        'INSERT INTO people ("big","born","name","photo") VALUES (?,?,?,?)',
        ["1152921504606846976", "1970-01-01T00:00:00.000Z", "ada", "AQI="],
      ],
      [
        "database::query",
        "SELECT name FROM people WHERE name IN (?,?) AND big = ?",
        ["ada", "grace", "x"],
      ],
    ]
  );
});

test("reads go to database::query and everything else to database::execute", async () => {
  const { calls, run } = setup();
  const out = await run(
    Effect.gen(function* route() {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE t (n INTEGER)`;
      const inserted =
        yield* sql`INSERT INTO t (n) VALUES (${1}), (${2}) RETURNING n`;
      yield* sql`WITH x AS (SELECT 3 AS n) INSERT INTO t (n) SELECT n FROM x`;
      const selected =
        yield* sql`/* a comment */ WITH x AS (SELECT n FROM t) SELECT n FROM x`;
      const values = yield* sql`SELECT n, n * 10 AS m FROM t ORDER BY n`.values;
      return { inserted, selected, values };
    })
  );
  assert.deepEqual(
    calls.map(({ id }) => id),
    [
      "database::execute",
      "database::execute",
      "database::execute",
      "database::query",
      "database::query",
    ]
  );
  assert.deepEqual(out, {
    inserted: [{ n: 1 }, { n: 2 }],
    selected: [{ n: 1 }, { n: 2 }, { n: 3 }],
    values: [
      [1, 10],
      [2, 20],
      [3, 30],
    ],
  });
});

test("a transaction runs begin, its statements on the transaction, then commit", async () => {
  const { calls, ids, open, run } = setup();
  const out = await run(
    Effect.gen(function* commit() {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE t (n INTEGER)`;
      calls.length = 0;
      const inside = yield* sql.withTransaction(
        Effect.andThen(sql`INSERT INTO t (n) VALUES (${1})`, count("t"))
      );
      return { after: yield* count("t"), inside };
    })
  );
  assert.deepEqual(ids().slice(0, 4), [
    "database::beginTransaction",
    "database::transactionExecute",
    "database::transactionQuery",
    "database::commitTransaction",
  ]);
  assert.equal(calls[0]?.input.isolation, "serializable");
  const transactionIds = new Set(
    calls.slice(1, 4).map(({ input }) => input.transaction_id)
  );
  assert.equal(transactionIds.size, 1);
  assert.deepEqual(out, { after: 1, inside: 1 });
  assert.equal(open.size, 0);
});

test("a failed transaction rolls back", async () => {
  const { calls, ids, open, run } = setup();
  const out = await run(
    Effect.gen(function* failed() {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE t (n INTEGER)`;
      calls.length = 0;
      const error = yield* Effect.flip(
        sql.withTransaction(
          Effect.andThen(
            sql`INSERT INTO t (n) VALUES (${1})`,
            Effect.fail("boom")
          )
        )
      );
      return { after: yield* count("t"), error };
    })
  );
  assert.deepEqual(ids().slice(0, 3), [
    "database::beginTransaction",
    "database::transactionExecute",
    "database::rollbackTransaction",
  ]);
  assert.deepEqual(out, { after: 0, error: "boom" });
  assert.equal(open.size, 0);
});

test("an interrupted transaction rolls back and frees the write lock", async () => {
  const { calls, ids, open, run } = setup();
  const out = await run(
    Effect.gen(function* interrupted() {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE t (n INTEGER)`;
      calls.length = 0;
      const started = yield* Deferred.make<undefined>();
      const fiber = yield* sql
        .withTransaction(
          Effect.andThen(
            sql`INSERT INTO t (n) VALUES (${1})`,
            Effect.andThen(Deferred.succeed(started, undefined), Effect.never)
          )
        )
        .pipe(Effect.forkChild);
      yield* Deferred.await(started);
      yield* Fiber.interrupt(fiber);
      const afterInterrupt = yield* count("t");
      yield* sql`INSERT INTO t (n) VALUES (${2})`;
      return { afterInterrupt, afterWrite: yield* count("t") };
    })
  );
  assert.deepEqual(ids().slice(0, 3), [
    "database::beginTransaction",
    "database::transactionExecute",
    "database::rollbackTransaction",
  ]);
  assert.deepEqual(out, { afterInterrupt: 0, afterWrite: 1 });
  assert.equal(open.size, 0);
});

test("a rollback that fails is sent once more when the transaction's scope closes", async () => {
  let rollbacks = 0;
  const { ids, open, run } = setup({}, (made, proceed) => {
    if (made.functionId !== "database::rollbackTransaction") {
      return proceed;
    }
    rollbacks += 1;
    return rollbacks === 1
      ? Effect.fail(
          new CallFailed({
            code: "TIMEOUT",
            functionId: made.functionId,
            message: "no answer",
          })
        )
      : proceed;
  });
  await run(
    Effect.gen(function* failedRollback() {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE t (n INTEGER)`;
      yield* Effect.exit(
        sql.withTransaction(
          Effect.andThen(sql`INSERT INTO t (n) VALUES (1)`, Effect.fail("no"))
        )
      );
    })
  );
  assert.deepEqual(ids().slice(-2), [
    "database::transactionExecute",
    "database::rollbackTransaction",
  ]);
  assert.equal(rollbacks, 2);
  assert.equal(open.size, 0);
});

test("cells of BLOB columns come back as bytes", async () => {
  const { run } = setup();
  const rows = await run(
    Effect.gen(function* blobs() {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE files (name TEXT, data BLOB)`;
      yield* sql`INSERT INTO files ${sql.insert({ data: new Uint8Array([1, 2, 3]), name: "a" })}`;
      yield* sql`INSERT INTO files (name, data) VALUES ('b', X'0405')`;
      return yield* sql`SELECT name, data, X'0405' AS computed FROM files ORDER BY name`;
    })
  );
  assert.deepEqual(rows, [
    { computed: "BAU=", data: new Uint8Array([1, 2, 3]), name: "a" },
    { computed: "BAU=", data: new Uint8Array([4, 5]), name: "b" },
  ]);
});

test("worker errors become SqlError reasons with the failed call as cause", async () => {
  const { run } = setup();
  const out = await run(
    Effect.gen(function* errors() {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE u (name TEXT UNIQUE)`;
      yield* sql`INSERT INTO u (name) VALUES ('ada')`;
      const unique = yield* Effect.flip(
        sql`INSERT INTO u (name) VALUES ('ada')`
      );
      const syntax = yield* Effect.flip(sql`SELEC 1`);
      // A second client does not wait for this one's transactions: it meets SQLite's lock.
      const other = yield* Sql.make().pipe(Effect.provide(Reactivity.layer));
      const busy = yield* sql.withTransaction(
        Effect.andThen(
          sql`INSERT INTO u (name) VALUES ('b')`,
          Effect.flip(other`INSERT INTO u (name) VALUES ('c')`)
        )
      );
      const short = yield* Sql.make({ transactionTimeout: "1 millis" }).pipe(
        Effect.provide(Reactivity.layer)
      );
      const expired = yield* Effect.flip(
        short.withTransaction(
          Effect.andThen(Effect.sleep("20 millis"), short`SELECT 1`)
        )
      );
      return { busy, expired, syntax, unique };
    })
  );
  assert.deepEqual(reasonOf(out.unique), {
    cause: "database::execute",
    tag: "ConstraintError",
  });
  assert.deepEqual(reasonOf(out.syntax), {
    cause: "database::execute",
    tag: "UnknownError",
  });
  assert.deepEqual(reasonOf(out.busy), {
    cause: "database::execute",
    tag: "LockTimeoutError",
  });
  assert.deepEqual(reasonOf(out.expired), {
    cause: "database::transactionQuery",
    tag: "ConnectionError",
  });
  const missing = await Effect.runPromise(
    Effect.flip(
      SqlClient.SqlClient.pipe(Effect.flatMap((sql) => sql`SELECT 1`))
    ).pipe(Effect.provide(Sql.layer().pipe(Layer.provide(testWorker()))))
  );
  assert.deepEqual(reasonOf(missing), {
    cause: "database::query",
    tag: "ConnectionError",
  });
});

test("a read the worker refuses as a write is sent again to execute", async () => {
  const calls: string[] = [];
  const refusing = serve(
    implement(Database.query, () =>
      Effect.andThen(
        Effect.sync(() => calls.push("query")),
        refuse({
          code: "DRIVER_ERROR",
          inner_code: "READ_ONLY",
          message: "writes",
        })
      )
    ),
    implement(Database.execute, () =>
      Effect.sync(() => {
        calls.push("execute");
        return { affected_rows: 1, returned_rows: [{ n: 1 }] };
      })
    )
  );
  const live = Layer.merge(Sql.layer(), refusing).pipe(
    Layer.provideMerge(testWorker())
  );
  const rows = await Effect.runPromise(
    SqlClient.SqlClient.pipe(
      Effect.flatMap((sql) => sql`SELECT 1 AS n`),
      Effect.provide(live)
    )
  );
  assert.deepEqual(rows, [{ n: 1 }]);
  assert.deepEqual(calls, ["query", "execute"]);
});

test("a statement that hangs fails after statementTimeout on this side", async () => {
  const hanging = serve(
    implement(Database.execute, () => Effect.never),
    implement(Database.query, () => Effect.never)
  );
  const live = Layer.merge(
    Sql.layer({ statementTimeout: "30 millis" }),
    hanging
  ).pipe(Layer.provideMerge(testWorker()));
  const errors = await Effect.runPromise(
    SqlClient.SqlClient.pipe(
      Effect.flatMap((sql) =>
        Effect.all([
          Effect.flip(sql`SELECT 1`),
          Effect.flip(sql`DELETE FROM t`),
        ])
      ),
      Effect.provide(live)
    )
  );
  // The write may still land in the worker, so it must not look retryable; the read may.
  assert.deepEqual(
    errors.map((error) => [
      error.reason._tag,
      error.reason.cause instanceof CallFailed && error.reason.cause.code,
      error.isRetryable,
    ]),
    [
      ["StatementTimeoutError", "TIMEOUT", true],
      ["UnknownError", "TIMEOUT", false],
    ]
  );
});

test(".values keeps the SQL's column order, or fails where the worker lost it", async () => {
  const { run } = setup();
  const out = await run(
    Effect.gen(function* positions() {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE t (n INTEGER, name TEXT)`;
      const one =
        yield* sql`INSERT INTO t (n, name) VALUES (1, 'a') RETURNING n`.values;
      const pragma = yield* sql`PRAGMA table_info(t)`.values;
      const shared = yield* Effect.flip(sql`SELECT 1 AS a, 2 AS a`.values);
      const returning = yield* Effect.flip(
        sql`INSERT INTO t (n, name) VALUES (2, 'b') RETURNING name, n`.values
      );
      return { one, pragma, returning, shared };
    })
  );
  assert.deepEqual(out.one, [[1]]);
  assert.deepEqual(out.pragma[0], [0, "n", "INTEGER", 0, null, 0]);
  assert.match(out.shared.message, /share a name/u);
  assert.match(out.returning.message, /column order/u);
});

test("bigint parameters in the safe range bind as numbers", async () => {
  const { run } = setup();
  const [row] = await run(
    Effect.gen(function* bigints() {
      const sql = yield* SqlClient.SqlClient;
      return yield* sql`SELECT ${3n} > 4 AS gt, ${2n ** 60n} AS big`;
    })
  );
  assert.deepEqual({ ...row }, { big: "1152921504606846976", gt: 0 });
});

// begin and transactionExecute answer; commit fails without an answer from the worker.
const unansweredCommit = (rollback: "gone" | "rolled back") => {
  const calls: string[] = [];
  const seen = (id: string) => Effect.sync(() => calls.push(id));
  const stub = serve(
    implement(Database.beginTransaction, () =>
      Effect.as(seen("begin"), {
        transaction: { expires_at: "2100-01-01T00:00:00Z", id: "t1" },
      })
    ),
    implement(Database.transactionExecute, () =>
      Effect.as(seen("execute"), { affected_rows: 1, returned_rows: [] })
    ),
    implement(Database.commitTransaction, () =>
      Effect.andThen(
        seen("commit"),
        Effect.die(new Error("the connection to the engine closed"))
      )
    ),
    implement(Database.rollbackTransaction, () =>
      Effect.andThen(
        seen("rollback"),
        rollback === "gone"
          ? refuse({ code: "TRANSACTION_NOT_FOUND", transaction_id: "t1" })
          : Effect.succeed({ rolled_back: true })
      )
    )
  );
  const live = Layer.merge(Sql.layer(), stub).pipe(
    Layer.provideMerge(testWorker())
  );
  const error = Effect.runPromise(
    SqlClient.SqlClient.pipe(
      Effect.flatMap((sql) =>
        Effect.flip(sql.withTransaction(sql`INSERT INTO t (n) VALUES (1)`))
      ),
      Effect.provide(live)
    )
  );
  return { calls, error };
};

test("a commit with no answer is an unknown outcome unless a rollback proves it did not run", async () => {
  const gone = unansweredCommit("gone");
  const unknown = await gone.error;
  assert.deepEqual(gone.calls, ["begin", "execute", "commit", "rollback"]);
  assert.equal(unknown.reason._tag, "UnknownError");
  assert.equal(unknown.isRetryable, false);
  assert.match(unknown.message, /may have been applied/u);
  const rolledBack = unansweredCommit("rolled back");
  const known = await rolledBack.error;
  assert.deepEqual(rolledBack.calls, [
    "begin",
    "execute",
    "commit",
    "rollback",
  ]);
  assert.doesNotMatch(known.message, /may have been applied/u);
});

// The worker runs the statement, then its answer is lost. Nothing in the client sends a write again.
const lostAnswer = async (
  functionId: string,
  turn: number,
  write: (sql: SqlClient.SqlClient) => Effect.Effect<unknown, SqlError.SqlError>
) => {
  const { intercept, seen } = loseAnswer(functionId, [turn]);
  const { ids, main, open, run } = setup({}, intercept);
  const error = await run(
    Effect.gen(function* lost() {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE t (n INTEGER)`;
      return yield* Effect.flip(write(sql));
    })
  );
  const rows = main.prepare("SELECT count(*) AS n FROM t").get()?.n;
  return {
    calls: ids().slice(1),
    error,
    lost: seen.lost,
    open: open.size,
    rows,
  };
};

test("a plain write whose answer was lost is an UnknownError, not retryable, and applied once", async () => {
  const out = await lostAnswer(
    "database::execute",
    2,
    (sql) => sql`INSERT INTO t (n) VALUES (1)`
  );
  assert.equal(out.lost, 1);
  assert.deepEqual(out.calls, ["database::execute"]);
  assert.equal(out.error.reason._tag, "UnknownError");
  assert.equal(out.error.isRetryable, false);
  assert.match(out.error.message, /may have been applied/u);
  assert.equal(out.rows, 1);
});

test("a statement in a transaction whose answer was lost rolls the transaction back", async () => {
  const out = await lostAnswer("database::transactionExecute", 1, (sql) =>
    sql.withTransaction(sql`INSERT INTO t (n) VALUES (1)`)
  );
  assert.equal(out.lost, 1);
  assert.deepEqual(out.calls, [
    "database::beginTransaction",
    "database::transactionExecute",
    "database::rollbackTransaction",
  ]);
  // Nothing of the transaction is applied, so running it again is safe.
  assert.equal(out.error.reason._tag, "StatementTimeoutError");
  assert.equal(out.rows, 0);
  assert.equal(out.open, 0);
});

test("a begin whose answer was lost leaves its transaction open until the worker's deadline", async () => {
  const out = await lostAnswer("database::beginTransaction", 1, (sql) =>
    sql.withTransaction(sql`INSERT INTO t (n) VALUES (1)`)
  );
  assert.equal(out.lost, 1);
  // The id came only in the lost answer: there is nothing to roll back by.
  assert.deepEqual(out.calls, ["database::beginTransaction"]);
  assert.equal(out.error.reason._tag, "StatementTimeoutError");
  assert.equal(out.rows, 0);
  assert.equal(out.open, 1);
});

test("a commit whose answer was lost is an UnknownError, not retryable, and committed once", async () => {
  const out = await lostAnswer("database::commitTransaction", 1, (sql) =>
    sql.withTransaction(sql`INSERT INTO t (n) VALUES (1)`)
  );
  assert.equal(out.lost, 1);
  assert.deepEqual(out.calls, [
    "database::beginTransaction",
    "database::transactionExecute",
    "database::commitTransaction",
    "database::rollbackTransaction",
  ]);
  assert.equal(out.error.reason._tag, "UnknownError");
  assert.equal(out.error.isRetryable, false);
  assert.match(out.error.message, /may have been applied/u);
  assert.equal(out.rows, 1);
});

test("maxRows and statementTimeout reach database::query", async () => {
  const { calls, run } = setup({ maxRows: 2, statementTimeout: "2 seconds" });
  const out = await run(
    Effect.gen(function* limits() {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE t (n INTEGER)`;
      yield* sql`INSERT INTO t (n) VALUES (1), (2), (3)`;
      const tooMany = yield* Effect.flip(sql`SELECT n FROM t`);
      return {
        limited: yield* sql`SELECT n FROM t ORDER BY n LIMIT 2`,
        tooMany: tooMany.message,
      };
    })
  );
  assert.deepEqual(out, {
    limited: [{ n: 1 }, { n: 2 }],
    tooMany: "the result has more rows than maxRows allows",
  });
  const query = calls.find(({ id }) => id === "database::query");
  assert.equal(query?.input.max_rows, 2);
  assert.equal(query?.input.timeout_ms, 2000);
});

test('nested: "fail" refuses a nested transaction', async () => {
  const { calls, ids, run } = setup();
  const error = await run(
    Effect.gen(function* nested() {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE t (n INTEGER)`;
      calls.length = 0;
      return yield* Effect.flip(
        sql.withTransaction(sql.withTransaction(sql`SELECT 1`))
      );
    })
  );
  assert.match(error.message, /SAVEPOINT/u);
  assert.deepEqual(ids(), [
    "database::beginTransaction",
    "database::rollbackTransaction",
  ]);
});

test('nested: "join" runs the inner level in the outer transaction, all or nothing', async () => {
  const { calls, ids, run } = setup({ nested: "join" });
  const out = await run(
    Effect.gen(function* joined() {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE t (n INTEGER)`;
      calls.length = 0;
      yield* sql.withTransaction(
        Effect.andThen(
          sql`INSERT INTO t (n) VALUES (1)`,
          sql.withTransaction(sql`INSERT INTO t (n) VALUES (2)`)
        )
      );
      const joinedIds = ids();
      const committed = yield* count("t");
      const error = yield* Effect.flip(
        sql.withTransaction(
          Effect.andThen(
            sql`INSERT INTO t (n) VALUES (3)`,
            Effect.ignore(
              sql.withTransaction(
                Effect.andThen(
                  sql`INSERT INTO t (n) VALUES (4)`,
                  Effect.fail("inner")
                )
              )
            )
          )
        )
      );
      return {
        committed,
        error: error.message,
        joinedIds,
        last: yield* count("t"),
      };
    })
  );
  assert.deepEqual(out.joinedIds, [
    "database::beginTransaction",
    "database::transactionExecute",
    "database::transactionExecute",
    "database::commitTransaction",
  ]);
  assert.equal(out.committed, 2);
  assert.match(out.error, /joined inner transaction failed/u);
  assert.equal(out.last, 2);
  assert.equal(ids().at(-2), "database::rollbackTransaction");
});

class Person extends Model.Class<Person>("Person")({
  age: Schema.Int,
  // Generated by the database, and the key of updates.
  id: Model.Field({ json: Schema.Int, select: Schema.Int, update: Schema.Int }),
  name: Schema.String,
}) {}

test("Migrator, SqlModel and SqlSchema run on the worker unchanged", async () => {
  const { run } = setup();
  const out = await run(
    Effect.gen(function* modules() {
      const sql = yield* SqlClient.SqlClient;
      const migrate = Migrator.make({})({
        loader: Migrator.fromRecord({
          "1_create_people": sql`CREATE TABLE people (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, age INTEGER NOT NULL)`,
        }),
        table: "migrations",
      });
      const first = yield* migrate;
      const second = yield* migrate;
      const people = yield* SqlModel.makeRepository(Person, {
        idColumn: "id",
        spanPrefix: "People",
        tableName: "people",
      });
      const grace = yield* people.insert(
        Person.insert.make({ age: 45, name: "grace" })
      );
      yield* people.insert(Person.insert.make({ age: 9, name: "kid" }));
      const found = yield* people.findById(grace.id);
      const adults = yield* SqlSchema.findAll({
        execute: (min) => sql`SELECT * FROM people WHERE age >= ${min}`,
        Request: Schema.Int,
        Result: Person,
      })(18);
      return {
        adults: adults.map((person) => person.name),
        first,
        found,
        grace,
        second,
      };
    })
  );
  assert.deepEqual(out.first, [[1, "create_people"]]);
  assert.deepEqual(out.second, []);
  assert.ok(out.grace instanceof Person);
  assert.equal(out.found.name, "grace");
  assert.deepEqual(out.adults, ["grace"]);
});

test("PersistedQueue.layerStoreSql offers, takes and redelivers a failed element", async () => {
  const database = databaseInMemory();
  const live = PersistedQueue.layer.pipe(
    Layer.provide(
      PersistedQueue.layerStoreSql({
        pollInterval: "10 millis",
        tableName: "queue",
      })
    ),
    Layer.provideMerge(Layer.merge(Sql.layer(), database.layer)),
    Layer.provideMerge(testWorker())
  );
  const out = await Effect.runPromise(
    Effect.gen(function* queue() {
      const jobs = yield* PersistedQueue.make({
        maxAttempts: 3,
        name: "jobs",
        // No delay: the SQL store rounds a retry delay up to whole seconds of the database's clock.
        retrySchedule: Schedule.spaced(0),
        schema: Schema.Struct({ n: Schema.Int }),
      });
      yield* jobs.offer({ n: 1 });
      const failed = yield* Effect.flip(
        jobs.take((job, { attempts }) => Effect.fail({ attempts, job }))
      );
      const redelivered = yield* jobs.take((job, { attempts }) =>
        Effect.succeed({ attempts, job })
      );
      return { failed, redelivered };
    }).pipe(Effect.provide(live))
  );
  assert.deepEqual(out, {
    failed: { attempts: 1, job: { n: 1 } },
    redelivered: { attempts: 2, job: { n: 1 } },
  });
  const [row] = database.main
    .prepare("SELECT state, attempts FROM queue")
    .all();
  assert.deepEqual({ ...row }, { attempts: 2, state: "completed" });
});

test("Persistence.layerBackingSql stores, expires and clears, and a second client reads it", async () => {
  const database = databaseInMemory();
  // Each client is its own SqlClient and worker on the same database, as two processes are.
  const client = () =>
    Persistence.layerBackingSql.pipe(
      Layer.provide(Sql.layer()),
      Layer.provideMerge(database.layer),
      Layer.provideMerge(testWorker())
    );
  const store = Persistence.BackingPersistence.pipe(
    Effect.flatMap((backing) => backing.make("people"))
  );
  const written = await Effect.runPromise(
    Effect.gen(function* write() {
      const people = yield* store;
      yield* people.set("ada", { born: 1815 }, undefined);
      yield* people.set("brief", { gone: true }, Duration.millis(20));
      const fresh = yield* people.get("brief");
      yield* TestClock.adjust("40 millis");
      return { expired: yield* people.get("brief"), fresh };
    }).pipe(
      Effect.scoped,
      // Expiry is read from Effect's Clock.
      Effect.provide(client().pipe(Layer.provideMerge(TestClock.layer())))
    )
  );
  assert.deepEqual(written, { expired: undefined, fresh: { gone: true } });
  const read = await Effect.runPromise(
    Effect.gen(function* readBack() {
      const people = yield* store;
      const many = yield* people.getMany(["ada", "missing"]);
      yield* people.remove("ada");
      const removed = yield* people.get("ada");
      yield* people.set("grace", { born: 1906 }, undefined);
      yield* people.clear;
      return { cleared: yield* people.get("grace"), many, removed };
    }).pipe(Effect.scoped, Effect.provide(client()))
  );
  assert.deepEqual(read, {
    cleared: undefined,
    many: [{ born: 1815 }, undefined],
    removed: undefined,
  });
});

/** A database worker that is on the engine only from its `there`-th call on. */
const startsLate = (there: number, code = "function_not_found") => {
  let asked = 0;
  const intercept: NonNullable<TestLayerOptions["intercept"]> = (
    { functionId },
    proceed
  ) => {
    asked += 1;
    return asked < there
      ? Effect.fail(
          new CallFailed({ code, functionId, message: "not on the engine" })
        )
      : proceed;
  };
  return { asked: () => asked, intercept };
};

/** Makes a table as a worker does at its start, moving the clock until that is over. */
const startedOn = async (
  options: Sql.Options,
  intercept: NonNullable<TestLayerOptions["intercept"]>
) => {
  const database = databaseInMemory();
  const tables = Layer.effectDiscard(
    Effect.gen(function* makeTables() {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE people (name TEXT)`;
    })
  ).pipe(
    Layer.provide(Sql.layer(options)),
    Layer.provide(database.layer),
    Layer.provide(testWorker({ intercept }))
  );
  const made = await Effect.runPromise(
    Effect.gen(function* start() {
      const fiber = yield* Effect.forkScoped(
        Effect.exit(Effect.scoped(Layer.build(tables)))
      );
      const isOver = Effect.sync(() => fiber.pollUnsafe() !== undefined);
      yield* advanceUntil("the start is over", isOver, "1 second");
      return yield* Fiber.join(fiber);
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer()))
  );
  return {
    made: made._tag === "Success",
    writes: database.calls.filter(({ id }) => id === "database::execute"),
  };
};

test("a worker started before the database makes its tables once it is there", async () => {
  const late = startsLate(4);
  const { made, writes } = await startedOn(
    { waitAtStart: "1 minute" },
    late.intercept
  );
  assert.equal(made, true);
  assert.equal(writes.length, 1);
  assert.equal(late.asked(), 5);
});

test("a first question that gets no answer is asked again", async () => {
  let asked = 0;
  const { made } = await startedOn(
    { statementTimeout: "1 minute", waitAtStart: "1 minute" },
    ({ functionId }, proceed) => {
      if (!functionId.startsWith("database::")) {
        return proceed;
      }
      asked += 1;
      // The clock stands still while a call is out, so this one moves it past its own time.
      return asked === 1
        ? Effect.andThen(TestClock.adjust("6 seconds"), Effect.never)
        : proceed;
    }
  );
  assert.equal(made, true);
  assert.equal(asked, 3);
});

test("a database that stays away is waited for as long as was said, then the start fails", async () => {
  const never = startsLate(Number.POSITIVE_INFINITY);
  const { made } = await startedOn(
    { waitAtStart: "5 seconds" },
    never.intercept
  );
  assert.equal(made, false);
  // At once, after each of the seconds, and the table's own statement.
  assert.ok(never.asked() >= 6 && never.asked() <= 7, String(never.asked()));
});

test("without a wait, and for a failure that waiting does not mend, nothing is asked again", async () => {
  const absent = startsLate(2);
  const unwaited = await startedOn({}, absent.intercept);
  assert.equal(unwaited.made, false);
  assert.equal(absent.asked(), 1);
  const refused = startsLate(2, "FORBIDDEN");
  const { made } = await startedOn(
    { waitAtStart: "1 minute" },
    refused.intercept
  );
  assert.equal(made, true);
  assert.equal(refused.asked(), 2);
});
