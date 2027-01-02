import type { Area } from "../types.ts";

// Every engine run in this area needs iii's `database` worker, which the engine the workers run on
// does not have. They ran on a scratch engine (iii 0.27.1, stock `database` 0.6.8), except
// `live/map-sql-sqlite-node.ts`, which needs no `database` worker.
const SCRATCH =
  "Ran on a scratch engine (iii 0.27.1 with the stock `database` worker 0.6.8, its default SQLite connection): the engine the workers run on has no `database` worker.";

const BOTH =
  "On isolated iii 0.27.1 engines with stock `database` 0.6.8, `live/postgres.ts` runs on PostgreSQL 18.7 and the other scripts use SQLite.";

export const area: Area = {
  title: "SQL",
  rows: [
    {
      id: "sqlclient-and-sqlerror",
      capability:
        "`SqlClient` (template tag, `sql.insert`, `sql.in`, `.values`, `.raw`, `.unprepared`) and `SqlError`",
      onIii:
        "Each statement is one call to the engine's `database` worker, and the worker's errors become Effect's reasons (`UniqueViolation`, `LockTimeoutError`). SQLite unless `dialect` names PostgreSQL.",
      backedBy: "`database::query`, `database::execute`",
      adapter:
        "`iii-effect-adapters/sql-client` `layer({ connection, dialect, maxRows, statementTimeout, transactionTimeout, nested })`",
      status: "adapter",
      evidence: {
        engine: [
          "packages/iii-effect-adapters/live/sql-client.ts",
          "packages/iii-effect-adapters/live/postgres.ts",
        ],
        test: [
          "packages/iii-effect-adapters/tests/sql-client.test.ts",
          "packages/iii-effect-adapters/tests/sql-postgres.test.ts",
        ],
        source: [
          "packages/iii-effect-adapters/src/sql-client.ts",
          "packages/iii-effect-adapters/src/sql-connection.ts",
          "packages/iii-effect-adapters/src/sql-postgres.ts",
          "packages/iii-effect-adapters/src/database.ts",
        ],
        note: BOTH,
      },
    },
    {
      id: "withtransaction-aftercommit",
      capability: "`withTransaction`, `afterCommit`",
      onIii:
        "One worker transaction (`BEGIN IMMEDIATE` on SQLite, `SERIALIZABLE` on PostgreSQL), committed on success and rolled back on failure or interruption. `afterCommit` runs once the worker's commit has answered, outside the transaction, and not after a rollback.",
      backedBy:
        "`database::beginTransaction`, `database::transactionQuery`, `database::transactionExecute`, `database::commitTransaction`, `database::rollbackTransaction`",
      adapter: "`iii-effect-adapters/sql-client`",
      status: "adapter",
      evidence: {
        engine: [
          "packages/iii-effect-adapters/live/sql-client.ts",
          "packages/iii-effect-adapters/live/map-sql.ts",
          "packages/iii-effect-adapters/live/postgres.ts",
        ],
        test: [
          "packages/iii-effect-adapters/tests/sql-client.test.ts",
          "packages/iii-effect-adapters/tests/map-sql-transactions.test.ts",
        ],
        source: ["effect/src/sql/SqlClient.ts"],
        note: BOTH,
      },
    },
    {
      id: "a-nested-withtransaction",
      capability: "A nested `withTransaction`",
      onIii:
        'The worker refuses `SAVEPOINT` (`INVALID_PARAM`), so `nested: "fail"` refuses an inner transaction and `nested: "join"` runs it inside the outer one, all or nothing. A joined level\'s `afterCommit` waits for the outer commit.',
      backedBy: "as `withTransaction`",
      adapter: "`iii-effect-adapters/sql-client`",
      status: "adapter",
      evidence: {
        engine: ["packages/iii-effect-adapters/live/map-sql.ts"],
        test: [
          "packages/iii-effect-adapters/tests/sql-client.test.ts",
          "packages/iii-effect-adapters/tests/map-sql-transactions.test.ts",
          "packages/iii-effect-adapters/tests/map-sql-sqlite-node.test.ts",
        ],
        note: `${SCRATCH} The worker on its current main still refuses \`SAVEPOINT\`, \`RELEASE\` and \`ROLLBACK TO\` in every statement function and has no savepoint function. \`@effect/sql-sqlite-node\` rolls back only the failed inner level of the same test.`,
      },
    },
    {
      id: "statement-stream-sqlstream",
      capability: "`statement.stream`, `SqlStream`",
      onIii:
        "No cursor: the whole result arrives in one `database::query`, capped by `maxRows` outside a transaction and uncapped inside one, then streams from memory.",
      backedBy: "`database::query`, `database::transactionQuery`",
      adapter: "`iii-effect-adapters/sql-client`",
      status: "adapter",
      evidence: {
        engine: ["packages/iii-effect-adapters/live/map-sql.ts"],
        test: [
          "packages/iii-effect-adapters/tests/map-sql-transactions.test.ts",
        ],
        source: [
          "packages/iii-effect-adapters/src/sql-connection.ts",
          "effect/src/sql/SqlStream.ts",
        ],
        note: `${SCRATCH} The worker on its current main has no cursor or chunked read; its only paging is \`database::browseTable\` (LIMIT/OFFSET, at most 1,000 rows a page), a console function.`,
      },
    },
    {
      id: "sqlschema-sqlmodel-makerepository-migrator-with-migrator",
      capability:
        "`SqlSchema`, `SqlModel.makeRepository`, `Migrator` with `Migrator.fromRecord`",
      onIii:
        "Typed rows from the worker. Pending migrations and their IDs commit together. A migration is recorded once and may run again after rollback.",
      backedBy: "as `SqlClient`",
      adapter: "none beyond the `SqlClient` adapter",
      status: "works",
      evidence: {
        engine: [
          "packages/iii-effect-adapters/live/sql-client.ts",
          "packages/iii-effect-adapters/live/postgres.ts",
        ],
        test: ["packages/iii-effect-adapters/tests/sql-client.test.ts"],
        note: BOTH,
      },
    },
    {
      id: "persistedqueue-layerstoresql",
      capability: "`PersistedQueue.layerStoreSql`",
      onIii:
        "A durable queue in the engine's database, polled every second by default.",
      backedBy: "as `SqlClient`",
      adapter: "none beyond the `SqlClient` adapter",
      status: "works",
      evidence: {
        engine: ["packages/iii-effect-adapters/live/sql-client.ts"],
        test: ["packages/iii-effect-adapters/tests/sql-client.test.ts"],
        source: ["effect/src/persistence/PersistedQueue.ts"],
        note: SCRATCH,
      },
    },
    {
      id: "persistence-layerbackingsql-persistence-layersql",
      capability: "`Persistence.layerBackingSql`, `Persistence.layerSql`",
      onIii: "Effect's persistence in a table of the engine's database.",
      backedBy: "as `SqlClient`",
      adapter: "none beyond the `SqlClient` adapter",
      status: "works",
      evidence: {
        engine: ["packages/iii-effect-adapters/live/map-sql.ts"],
        test: ["packages/iii-effect-adapters/tests/sql-client.test.ts"],
        source: ["effect/src/persistence/Persistence.ts"],
        note: `${SCRATCH} \`layerSql\` is \`Persistence.layer\` over \`layerBackingSql\`; only the backing layer was run.`,
      },
    },
    {
      id: "sqleventjournal-layer",
      capability: "`SqlEventJournal.layer`",
      onIii:
        "`EventLog`'s journal rows in the engine's database. Ids and payloads go into its `BLOB` columns as base64 text and come back as bytes. A journal write inside a caller's `withTransaction` needs `nested: \"join\"`.",
      backedBy: "as `SqlClient`",
      adapter: "none beyond the `SqlClient` adapter",
      status: "works",
      evidence: {
        engine: ["packages/iii-effect-adapters/live/map-sql.ts"],
        test: [
          "packages/iii-effect-adapters/tests/map-sql-journal.test.ts",
          "packages/iii-effect-adapters/tests/sql-client.test.ts",
        ],
        source: ["effect/src/eventlog/SqlEventJournal.ts"],
        unverified:
          "`writeFromRemote` and the remote cursors: they need `EventLogRemote`, which nothing here runs.",
        note: SCRATCH,
      },
    },
    {
      id: "eventlogremote-eventlogserver-sync",
      capability: "`EventLogRemote`, `EventLogServer` sync",
      onIii:
        "Sync between replicas is Effect RPC with streamed changes over an `RpcClient.Protocol`; nothing in this repository carries Effect RPC over iii calls.",
      backedBy: "nothing",
      adapter: "none",
      status: "designed",
      evidence: {
        source: [
          "effect/src/eventlog/EventLogRemote.ts",
          "effect/src/eventlog/EventLogServer.ts",
        ],
        unverified:
          "No sync was run, over any transport; no worker here uses `EventLog`.",
      },
    },
    {
      id: "reactivity-sql-reactive",
      capability: "`Reactivity`, `sql.reactive`",
      onIii:
        "Within one worker, a query runs again after a `Reactivity.mutation` of its keys; inside a transaction the invalidation waits for the worker's commit.",
      backedBy: "nothing: in-process",
      adapter: "none: `sql-client`'s `layer` provides `Reactivity`",
      status: "works",
      evidence: {
        test: [
          "packages/iii-effect-adapters/tests/map-sql-transactions.test.ts",
        ],
        source: [
          "effect/src/sql/SqlClient.ts",
          "effect/src/reactivity/Reactivity.ts",
        ],
        note: "Against the stand-in of the `database` worker; the invalidation is Effect's own code in the client process.",
      },
    },
    {
      id: "reactivity-from-on-row-changed",
      capability: "`Reactivity.invalidate` for writes made by other workers",
      onIii:
        "A function observing `database::on-row-changed` (args `db`, `table`) invalidates the table's key, and `sql.reactive` runs again. The worker reports each committed write once, after its commit, at most once and without replay.",
      backedBy: "`database::on-row-changed`",
      adapter:
        "none: a served function that calls `Reactivity.invalidate`, observing `database::on-row-changed`",
      status: "designed",
      evidence: {
        engine: ["packages/iii-effect-adapters/live/map-sql.ts"],
        test: [
          "packages/iii-effect-adapters/tests/map-sql-transactions.test.ts",
        ],
        note: `${SCRATCH} The worker's default capture (\`statements\`) sees only writes made through it, which on the engine's database is every worker's; \`capture: native\` also sees other clients of a Postgres, MySQL or SQLite file.`,
      },
    },
    {
      id: "mysql-through-the-database",
      capability: "MySQL through the `database` worker",
      onIii:
        "The worker speaks it, and `database::listDatabases` names each connection's `driver`. The client has SQLite and PostgreSQL; it would need MySQL's statements and the server's error numbers.",
      backedBy:
        "`database::listDatabases`, `database::query`, `database::execute`",
      adapter: "`iii-effect-adapters/sql-client`",
      status: "designed",
      evidence: {
        engine: ["packages/iii-effect-adapters/live/map-sql.ts"],
        source: [
          "packages/iii-effect-adapters/src/database.ts",
          "effect/src/sql/Statement.ts",
          "effect/src/sql/SqlError.ts",
        ],
        unverified:
          "No MySQL connection was configured or run; its error codes are read from the worker's source. The engine run shows only `listDatabases` naming a SQLite `driver`.",
        note: "Effect's core has no MySQL compiler or classifier; they live in `@effect/sql-mysql2`.",
      },
    },
    {
      id: "effect-sql-pg-effect-sql-sqlite",
      capability:
        "A Node SQL driver used directly: `@effect/sql-sqlite-node`, `@effect/sql-pg`, `@effect/sql-mysql2`, `@effect/sql-mssql`, `@effect/sql-libsql`, `@effect/sql-clickhouse`, `@effect/sql-pglite`",
      onIii:
        "An ordinary Node client whose data lives outside the engine, built once in the worker's layer and shared by its invocations. It is the choice for savepoints, `LISTEN` or a database the engine cannot reach. `.stream` dies in `@effect/sql-sqlite-node` 4.2.1.",
      backedBy: "nothing: in-process",
      adapter: "none",
      status: "works",
      evidence: {
        engine: ["packages/iii-effect-adapters/live/map-sql-sqlite-node.ts"],
        test: [
          "packages/iii-effect-adapters/tests/map-sql-sqlite-node.test.ts",
        ],
        source: ["@effect/sql-sqlite-node/src/SqliteClient.ts"],
        unverified:
          "Only `@effect/sql-sqlite-node` ran. The other drivers are not installed here; they are the same `SqlClient` over another database, and nothing about them (`LISTEN` included) was run.",
        note: "`@effect/sql-sqlite-node` 4.2.1 is a devDependency of `iii-effect-adapters`. The engine run served a function on the engine the workers run on, writing to a SQLite file in a temporary folder.",
      },
    },
  ],
};
