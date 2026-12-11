// Proof on an engine with iii's `database` worker (a scratch engine: the engine the workers run on
// has none): afterCommit, nested levels, `.stream`, Persistence and SqlEventJournal on the worker,
// `database::on-row-changed` driving `sql.reactive`, the worker's refusal of SAVEPOINT, and a
// write that outlives its caller's timeout. Every table it made is dropped at the end.
import {
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Schema,
  Stream,
} from "effect";
import { EventJournal, SqlEventJournal } from "effect/eventlog";
import { Persistence } from "effect/persistence";
import { Reactivity } from "effect/reactivity";
import { SqlClient } from "effect/sql";
import {
  call,
  defineFunction,
  EvlogLogger,
  implement,
  layer as worker,
  observe,
  serve,
} from "iii-effect";

import * as Database from "../src/database.ts";
import { layer } from "../src/sql-client.ts";

const NAME = `effx-sql-${process.pid}`;
const PREFIX = "effx_map_sql_";
const t = (name: string) => `${PREFIX}${name}`;
const journalTable = t("journal");
const remotesTable = t("remotes");
const created = [
  t("items"),
  t("watched"),
  t("slow"),
  "effect_persistence",
  journalTable,
  `${journalTable}_sequence`,
  `${journalTable}_sources`,
  remotesTable,
  `${remotesTable}_cursors`,
  `${remotesTable}_checkpoints`,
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

const countOf = (table: string) =>
  Effect.gen(function* countRows() {
    const sql = yield* SqlClient.SqlClient;
    const [row] = yield* sql<{
      n: number;
    }>`SELECT count(*) AS n FROM ${sql(table)}`;
    return row?.n ?? -1;
  });

const afterCommit = Effect.gen(function* afterCommit() {
  const sql = yield* SqlClient.SqlClient;
  const items = t("items");
  yield* sql`CREATE TABLE ${sql(items)} (n INTEGER)`;
  const seen: number[] = [];
  yield* sql.withTransaction(
    Effect.andThen(
      sql`INSERT INTO ${sql(items)} (n) VALUES (1)`,
      sql.afterCommit(
        Effect.flatMap(Effect.orDie(countOf(items)), (n) =>
          Effect.sync(() => seen.push(n))
        )
      )
    )
  );
  yield* Effect.exit(
    sql.withTransaction(
      Effect.andThen(
        sql.afterCommit(Effect.sync(() => seen.push(-1))),
        Effect.fail("boom")
      )
    )
  );
  check(
    "afterCommit runs after the worker's commit, reads the committed row, and not after a rollback",
    JSON.stringify(seen) === "[1]",
    JSON.stringify(seen)
  );
  const inner = yield* Effect.flip(
    sql.withTransaction(sql.withTransaction(sql`SELECT 1`))
  );
  check(
    'a nested withTransaction fails before it runs without nested: "join"',
    /SAVEPOINT/u.test(inner.message),
    inner.message
  );
  // The worker's own refusal, sent around the client.
  const refused = yield* sql
    .withTransaction(
      Effect.gen(function* savepoint() {
        const begun = yield* call(Database.beginTransaction, {});
        const out = yield* Effect.flip(
          call(Database.transactionExecute, {
            params: [],
            sql: "SAVEPOINT a",
            transaction_id: begun.transaction.id,
          })
        );
        yield* call(Database.rollbackTransaction, {
          transaction_id: begun.transaction.id,
        });
        return out;
      })
    )
    .pipe(Effect.orDie);
  check(
    "the worker refuses SAVEPOINT in a transaction",
    /INVALID_PARAM/u.test(refused.message),
    refused.message
  );
});

const streamed = Effect.gen(function* streamed() {
  const sql = yield* SqlClient.SqlClient;
  const items = t("items");
  yield* sql`INSERT INTO ${sql(items)} (n) WITH RECURSIVE c(x) AS (SELECT 2 UNION ALL SELECT x + 1 FROM c WHERE x < 5000) SELECT x FROM c`;
  const before = performance.now();
  const firstThree = yield* sql<{
    n: number;
  }>`SELECT n FROM ${sql(items)} ORDER BY n`.stream.pipe(
    Stream.take(3),
    Stream.runCollect
  );
  const ms = Math.round(performance.now() - before);
  check(
    "statement.stream answers from one read of the whole result",
    JSON.stringify(firstThree) === '[{"n":1},{"n":2},{"n":3}]',
    `${ms} ms for 3 of 5000 rows`
  );
});

const persistence = Effect.gen(function* persistence() {
  const backing = yield* Persistence.BackingPersistence;
  const store = yield* backing.make("effx-map-sql");
  yield* store.set("ada", { born: 1815 }, undefined);
  const got = yield* store.get("ada");
  yield* store.remove("ada");
  const removed = yield* store.get("ada");
  check(
    "Persistence.layerBackingSql stores, reads and removes on the worker",
    JSON.stringify(got) === '{"born":1815}' && removed === undefined,
    JSON.stringify({ got, removed })
  );
}).pipe(Effect.scoped, Effect.provide(Persistence.layerBackingSql));

const journal = Effect.gen(function* journal() {
  const events = yield* EventJournal.EventJournal;
  for (const key of ["a", "b"]) {
    yield* events.write({
      effect: () => Effect.void,
      event: "Opened",
      payload: new TextEncoder().encode(`opened ${key}`),
      primaryKey: key,
    });
  }
  const entries = yield* events.entries;
  const payloads = entries.map((entry) =>
    new TextDecoder().decode(entry.payload)
  );
  check(
    "SqlEventJournal writes and reads entries with their bytes on the worker",
    JSON.stringify(payloads) === '["opened a","opened b"]' &&
      entries.every((entry) => entry.id instanceof Uint8Array),
    JSON.stringify(payloads)
  );
}).pipe(
  Effect.provide(
    SqlEventJournal.layer({ entryTable: journalTable, remotesTable })
  )
);

// The target of an observer of `database::on-row-changed`: invalidates the table's queries.
const rowsChanged = defineFunction({
  description:
    "Invalidates the reactive queries of a table the database worker saw change.",
  id: `${NAME}::rows-changed`,
  input: Schema.Struct({
    input: Schema.Struct({ op: Schema.String, table: Schema.String }),
  }),
  internal: true,
  output: Schema.Struct({}),
});

const events: string[] = [];
const rowsChangedLive = implement(rowsChanged, ({ input }) =>
  Effect.gen(function* rowsChangedHandler() {
    const log = yield* EvlogLogger;
    log.set({ rows: input });
    events.push(`${input.op} ${input.table}`);
    const reactivity = yield* Reactivity.Reactivity;
    yield* reactivity.invalidate([input.table]);
    return {};
  })
);

const reactive = Effect.gen(function* reactive() {
  const sql = yield* SqlClient.SqlClient;
  const watched = t("watched");
  yield* sql`CREATE TABLE ${sql(watched)} (n INTEGER)`;
  yield* observe(
    {
      args: { db: "primary", table: watched },
      capture: ["input"],
      function_id: "database::on-row-changed",
    },
    rowsChanged
  );
  const seen: number[] = [];
  // runs[i] completes when the query has run i + 1 times.
  const runs = [
    yield* Deferred.make<undefined>(),
    yield* Deferred.make<undefined>(),
    yield* Deferred.make<undefined>(),
  ] as const;
  const fiber = yield* sql.reactive([watched], countOf(watched)).pipe(
    Stream.tap((n) =>
      Effect.suspend(() => {
        seen.push(n);
        const run = runs[seen.length - 1];
        return run === undefined
          ? Effect.void
          : Deferred.succeed(run, undefined);
      })
    ),
    Stream.take(3),
    Stream.runDrain,
    Effect.forkChild
  );
  const [, two, three] = runs;
  yield* Deferred.await(runs[0]);
  // A write the client never sees, as another worker's would be.
  yield* call(Database.execute, {
    params: [1],
    sql: `INSERT INTO ${watched} (n) VALUES (?)`,
  });
  const first = yield* Deferred.await(two).pipe(
    Effect.timeoutOption("10 seconds")
  );
  check(
    "database::on-row-changed reaches an observer, whose Reactivity.invalidate reruns sql.reactive",
    Option.isSome(first) && seen[0] === 0 && seen[1] === 1,
    `${JSON.stringify(seen)}, events ${JSON.stringify(events)}`
  );
  // Inside a worker transaction: the event comes after the commit, not with the statement.
  const begun = yield* call(Database.beginTransaction, {});
  yield* call(Database.transactionExecute, {
    params: [2],
    sql: `INSERT INTO ${watched} (n) VALUES (?)`,
    transaction_id: begun.transaction.id,
  });
  const early = yield* Deferred.await(three).pipe(
    Effect.timeoutOption("1 second")
  );
  yield* call(Database.commitTransaction, {
    transaction_id: begun.transaction.id,
  });
  const late = yield* Deferred.await(three).pipe(
    Effect.timeoutOption("10 seconds")
  );
  check(
    "a write in a worker transaction is reported after its commit",
    Option.isNone(early) && Option.isSome(late) && seen[2] === 2,
    JSON.stringify(seen)
  );
  yield* Fiber.interrupt(fiber);
});

/** A write the caller stopped waiting for: does it still run, and hold the lock while it does? */
const outlives = Effect.gen(function* outlives() {
  const sql = yield* SqlClient.SqlClient;
  const slow = t("slow");
  yield* sql`CREATE TABLE ${sql(slow)} (n INTEGER)`;
  const rows = Number(process.env.EFFX_SLOW_ROWS ?? 20_000_000);
  const before = performance.now();
  const timedOut = yield* Effect.flip(
    call(
      Database.execute,
      {
        params: [],
        sql: `INSERT INTO ${slow} (n) WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < ${rows}) SELECT x FROM c`,
      },
      { timeout: "300 millis" }
    )
  );
  const next = yield* Effect.exit(sql`INSERT INTO ${sql(slow)} (n) VALUES (0)`);
  const waited = Math.round(performance.now() - before);
  // The query's own timeout_ms, on a read of the same size.
  const readBefore = performance.now();
  const read = yield* Effect.exit(
    call(Database.query, {
      params: [],
      sql: `WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < ${rows}) SELECT count(*) AS n FROM c`,
      timeout_ms: 300,
    })
  );
  const readMs = Math.round(performance.now() - readBefore);
  const landed = yield* countOf(slow);
  check(
    "a write whose call timed out still runs in the worker and holds the write lock",
    timedOut.code === "TIMEOUT" && landed >= rows,
    `call failed with ${timedOut.code}; the next write ${Exit.isSuccess(next) ? "succeeded" : "failed"} after ${waited} ms; ${landed} rows landed`
  );
  check(
    "timeout_ms on a SQLite read does not stop it",
    Exit.isSuccess(read) && readMs > 300,
    `${Exit.isSuccess(read) ? "answered" : "failed"} after ${readMs} ms`
  );
});

const listDatabases = defineFunction({
  description: "The database worker's connections.",
  id: "database::listDatabases",
  input: Schema.Struct({}),
  output: Schema.Struct({
    databases: Schema.Array(
      Schema.Struct({ driver: Schema.String, name: Schema.String })
    ),
  }),
});

const dialect = Effect.gen(function* dialect() {
  const { databases } = yield* call(listDatabases, {});
  check(
    "database::listDatabases names each connection's driver",
    databases.length > 0,
    databases.map(({ driver, name }) => `${name}: ${driver}`).join(", ")
  );
});

const cleanUp = Effect.gen(function* cleanUp() {
  const sql = yield* SqlClient.SqlClient;
  for (const table of created) {
    yield* sql`DROP TABLE IF EXISTS ${sql(table)}`;
  }
  const { tables } = yield* call(Database.listTables, {});
  const left = tables
    .map((table) => table.name)
    .filter((name) => created.includes(name));
  check(
    "every table the script made is gone",
    left.length === 0,
    left.join(", ")
  );
});

const main = Effect.gen(function* main() {
  const probe = yield* call(Database.query, {
    params: [],
    sql: "SELECT 1",
  }).pipe(
    Effect.map(() => true),
    Effect.catchIf(
      (failed) => failed.code === "function_not_found",
      () => Effect.succeed(false)
    )
  );
  if (!probe) {
    return Option.some(
      "the engine in III_URL has no database worker: database::query is not there"
    );
  }
  yield* Effect.all(
    [afterCommit, streamed, persistence, journal, reactive, outlives, dialect],
    { discard: true }
  ).pipe(Effect.ensuring(Effect.orDie(cleanUp)));
  return Option.none<string>();
});

const live = serve(rowsChangedLive).pipe(
  Layer.provideMerge(layer({ transactionTimeout: "30 seconds" })),
  Layer.provideMerge(Reactivity.layer),
  Layer.provideMerge(
    worker({
      description: "Live check of Effect's SQL modules on the database worker.",
      name: NAME,
      version: "0.0.0-live",
    })
  )
);

const exit = await Effect.runPromiseExit(
  main.pipe(Effect.scoped, Effect.provide(live))
);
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
