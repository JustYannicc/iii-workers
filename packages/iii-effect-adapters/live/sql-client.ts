// Proof on the engine in III_URL: SqlClient on the `database` worker. A table, typed reads,
// transactions, a migration, a persisted queue and a 10k-row read, then every table it made goes.
import {
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Schedule,
  Schema,
} from "effect";
import { PersistedQueue } from "effect/persistence";
import { Migrator, SqlClient, SqlSchema } from "effect/sql";
import { call, layer as worker } from "iii-effect";

import * as Database from "../src/database.ts";
import { layer } from "../src/sql-client.ts";

const PREFIX = "signalbox_live_sql_";
const items = `${PREFIX}items`;
const people = `${PREFIX}people`;
const numbers = `${PREFIX}numbers`;
const migrations = `${PREFIX}migrations`;
const queueTable = `${PREFIX}queue`;
// PersistedQueue.layerStoreSql keeps its migrations in a table next to the queue.
const created = [
  items,
  people,
  numbers,
  migrations,
  queueTable,
  `${queueTable}_migrations`,
];
const failures: string[] = [];

const check = (label: string, ok: boolean, detail = "") => {
  console.log(
    `${ok ? "ok  " : "FAIL"} ${label}${detail === "" ? "" : `: ${detail}`}`
  );
  if (!ok) {
    failures.push(label);
  }
};

const Item = Schema.Struct({
  id: Schema.Int,
  name: Schema.String,
  size: Schema.Int,
});
const Count = Schema.Struct({ n: Schema.Int });
const Job = Schema.Struct({ n: Schema.Int });

const countNamed = (name: string) =>
  Effect.gen(function* countRows() {
    const sql = yield* SqlClient.SqlClient;
    const [row] = yield* SqlSchema.findAll({
      execute: (wanted) =>
        sql`SELECT count(*) AS n FROM ${sql(items)} WHERE name = ${wanted}`,
      Request: Schema.String,
      Result: Count,
    })(name);
    return row?.n;
  });

const tablesAndTyping = Effect.gen(function* tablesAndTyping() {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE ${sql(items)} (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, size INTEGER NOT NULL)`;
  const tagged =
    yield* sql`INSERT INTO ${sql(items)} (name, size) VALUES (${"ada"}, ${36}) RETURNING id, name`;
  check(
    "insert with the template tag",
    tagged[0]?.name === "ada",
    JSON.stringify(tagged)
  );
  yield* sql`INSERT INTO ${sql(items)} ${sql.insert([
    { name: "grace", size: 45 },
    { name: "edsger", size: 72 },
  ])}`;
  const big = yield* SqlSchema.findAll({
    execute: (min) =>
      sql`SELECT id, name, size FROM ${sql(items)} WHERE size >= ${min} ORDER BY size`,
    Request: Schema.Int,
    Result: Item,
  })(40);
  const names = big.map((item) => item.name).join(",");
  check(
    "sql.insert rows read back through SqlSchema.findAll",
    names === "grace,edsger",
    names
  );
  const duplicate = yield* Effect.flip(
    sql`INSERT INTO ${sql(items)} (name, size) VALUES ('ada', 1)`
  );
  check(
    "a generic SQLite constraint code is a ConstraintError",
    duplicate.reason._tag === "ConstraintError",
    `${duplicate.reason._tag}: ${duplicate.message}`
  );
});

const transactions = Effect.gen(function* transactions() {
  const sql = yield* SqlClient.SqlClient;
  const insert = (name: string) =>
    sql`INSERT INTO ${sql(items)} (name, size) VALUES (${name}, 1)`;
  const failed = yield* Effect.flip(
    sql.withTransaction(
      Effect.andThen(insert("rolled-back"), Effect.fail("boom"))
    )
  );
  check(
    "a failed transaction rolls back",
    failed === "boom" && (yield* countNamed("rolled-back")) === 0
  );
  yield* sql.withTransaction(insert("committed"));
  check(
    "a successful transaction commits",
    (yield* countNamed("committed")) === 1
  );

  const started = yield* Deferred.make<undefined>();
  const fiber = yield* sql
    .withTransaction(
      Effect.andThen(
        insert("interrupted"),
        Effect.andThen(Deferred.succeed(started, undefined), Effect.never)
      )
    )
    .pipe(Effect.forkChild);
  yield* Deferred.await(started);
  yield* Fiber.interrupt(fiber);
  // A transaction left open would hold the write lock: the next write would wait for the busy timeout.
  const before = performance.now();
  yield* insert("after-interrupt");
  const ms = Math.round(performance.now() - before);
  check(
    "an interrupted transaction rolls back and frees the write lock",
    (yield* countNamed("interrupted")) === 0 && ms < 1000,
    `next write took ${ms} ms`
  );
});

const migration = Effect.gen(function* migration() {
  const sql = yield* SqlClient.SqlClient;
  const migrate = Migrator.make({})({
    loader: Migrator.fromRecord({
      "1_create_people": sql`CREATE TABLE ${sql(people)} (id INTEGER PRIMARY KEY, name TEXT NOT NULL)`,
      "2_add_age": sql`ALTER TABLE ${sql(people)} ADD COLUMN age INTEGER`,
    }),
    table: migrations,
  });
  const first = yield* migrate;
  const second = yield* migrate;
  check(
    "Migrator.fromRecord runs each migration once",
    JSON.stringify(first) === '[[1,"create_people"],[2,"add_age"]]' &&
      second.length === 0,
    `${JSON.stringify(first)} then ${JSON.stringify(second)}`
  );
});

const queue = Effect.gen(function* queue() {
  const sql = yield* SqlClient.SqlClient;
  const jobs = yield* PersistedQueue.make({
    maxAttempts: 3,
    name: `${PREFIX}jobs`,
    retrySchedule: Schedule.spaced("10 millis"),
    schema: Job,
  });
  const id = yield* jobs.offer({ n: 1 });
  const failed = yield* Effect.flip(
    jobs.take((job, { attempts }) => Effect.fail({ attempts, job }))
  );
  const redelivered = yield* jobs.take((job, { attempts }) =>
    Effect.succeed({ attempts, job })
  );
  check(
    "PersistedQueue: offer, take, fail, redelivery",
    "job" in failed &&
      failed.attempts === 1 &&
      redelivered.attempts === 2 &&
      redelivered.job.n === 1,
    `failed ${JSON.stringify(failed)}, redelivered ${JSON.stringify(redelivered)}`
  );
  const rows =
    yield* sql`SELECT state, attempts FROM ${sql(queueTable)} WHERE id = ${id}`;
  check(
    "the queue row is completed",
    rows.length === 1 &&
      rows[0]?.state === "completed" &&
      rows[0]?.attempts === 2,
    JSON.stringify(rows)
  );
}).pipe(
  Effect.provide(
    PersistedQueue.layer.pipe(
      Layer.provide(
        PersistedQueue.layerStoreSql({
          pollInterval: "50 millis",
          tableName: queueTable,
        })
      )
    )
  )
);

const tenThousand = Effect.gen(function* tenThousand() {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE ${sql(numbers)} (n INTEGER PRIMARY KEY, label TEXT NOT NULL)`;
  yield* sql`INSERT INTO ${sql(numbers)} (n, label) WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 10000) SELECT x, 'row ' || x FROM c`;
  const before = performance.now();
  const rows = yield* SqlSchema.findAll({
    execute: (limit) =>
      sql`SELECT n, label FROM ${sql(numbers)} ORDER BY n LIMIT ${limit}`,
    Request: Schema.Int,
    Result: Schema.Struct({ label: Schema.String, n: Schema.Int }),
  })(10_000);
  const ms = Math.round(performance.now() - before);
  check(
    "a 10k-row select, decoded",
    rows.length === 10_000 && rows[9999]?.n === 10_000,
    `${ms} ms`
  );
});

// Every table goes, whatever happened above.
const cleanUp = Effect.gen(function* cleanUp() {
  const sql = yield* SqlClient.SqlClient;
  for (const table of created) {
    yield* sql`DROP TABLE IF EXISTS ${sql(table)}`;
  }
  const { tables } = yield* call(Database.listTables, {});
  const left = tables
    .map((table) => table.name)
    .filter((name) => name.startsWith(PREFIX));
  check(
    "database::listTables shows none of the script's tables",
    left.length === 0,
    left.join(", ")
  );
});

// PersistedQueue's table uses AUTOINCREMENT, which makes SQLite create `sqlite_sequence`, a table
// nobody can drop. Its rows for the dropped tables go; the empty table stays.
const SEQUENCE =
  "SELECT count(*) AS n FROM sqlite_master WHERE name = 'sqlite_sequence'";

/** Why the script must not run here, if it must not. */
const preflight = Effect.gen(function* preflight() {
  const probe = yield* call(Database.query, { params: [], sql: SEQUENCE }).pipe(
    Effect.map(Option.some),
    Effect.catchIf(
      (failed) => failed.code === "function_not_found",
      () => Effect.succeedNone
    )
  );
  if (Option.isNone(probe)) {
    return Option.some(
      "the engine in III_URL has no database worker: database::query is not there"
    );
  }
  return probe.value.rows[0]?.n === 0 &&
    process.env.III_LIVE_ALLOW_RESIDUE !== "1"
    ? Option.some(
        "this database has no sqlite_sequence table, and the queue check would leave an empty one behind; set III_LIVE_ALLOW_RESIDUE=1 to accept that"
      )
    : Option.none();
});

const checks = Effect.all(
  [tablesAndTyping, transactions, migration, queue, tenThousand],
  { discard: true }
).pipe(Effect.ensuring(Effect.orDie(cleanUp)));

/** The reason it refused to run, or none when it ran. */
const main = Effect.gen(function* main() {
  const refusal = yield* preflight;
  if (Option.isNone(refusal)) {
    yield* checks;
  }
  return refusal;
});

// Every statement here is quick; the timeouts only prove that both reach the engine.
const live = layer({
  statementTimeout: "10 seconds",
  transactionTimeout: "10 seconds",
}).pipe(
  Layer.provideMerge(
    worker({
      description: "Live check of iii-effect-adapters/SqlClient.",
      name: `signalbox-live-sql-client-${process.pid}`,
      version: "0.0.0-live",
    })
  )
);

const exit = await Effect.runPromiseExit(main.pipe(Effect.provide(live)));
if (Exit.isSuccess(exit) && Option.isSome(exit.value)) {
  console.error(exit.value.value);
  process.exit(2);
}
if (Exit.isFailure(exit)) {
  console.error(exit.cause);
  failures.push("the script failed");
}
console.log(
  failures.length === 0 ? "all checks passed" : `${failures.length} failed`
);
process.exit(failures.length === 0 ? 0 : 1);
