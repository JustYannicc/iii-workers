// Effect's `SqlClient` on iii's `database` worker: every statement is one engine call, so Effect's
// SQL modules (SqlModel, Migrator, PersistedQueue, …) keep their data in the engine's database.
import {
  Context,
  Duration,
  Effect,
  Layer,
  Option,
  Schedule,
  Semaphore,
} from "effect";
import type { Cause } from "effect";
import { Reactivity } from "effect/reactivity";
import { SqlClient, Statement } from "effect/sql";
import type { SqlConnection, SqlError } from "effect/sql";
import { call } from "iii-effect";
import type { CallFailed, IIIWorker } from "iii-effect";

import * as Database from "./database.ts";
import { makeStatements, unsupported } from "./sql-connection.ts";
import type { Transaction } from "./sql-connection.ts";
import { postgresCompiler } from "./sql-postgres.ts";

export { databaseCode } from "./database.ts";

/** Which driver and named connection to use on the database worker. */
export interface Options {
  /** The driver of the named connection. Defaults to SQLite. */
  readonly dialect?: "postgres" | "sqlite" | undefined;
  /** The worker's connection name (its `db`); omitted, its sole connection or `primary`. */
  readonly connection?: string | undefined;
  /**
   * A read outside a transaction that would return more rows fails instead of loading them all
   * (the worker's `max_rows`). Use LIMIT to ask for fewer rows. Reads in a transaction have no cap.
   */
  readonly maxRows?: number | undefined;
  /**
   * What a nested `withTransaction` does. The worker refuses SAVEPOINT, so no level can roll back
   * on its own. `"fail"` (the default) fails the inner level with a `SqlError` before it runs.
   * `"join"` runs it in the outer transaction: if it fails, the whole transaction rolls back, even
   * when the outer level catches the failure. Cluster's `SqlMessageStorage` nests transactions in
   * its migrations and needs `"join"`.
   */
  readonly nested?: "fail" | "join" | undefined;
  /**
   * How long one statement may take. It bounds every statement's call on this side (`call`'s
   * `timeout`) and goes to the worker as `timeout_ms` on reads outside a transaction. Neither stops
   * the statement inside the worker: on SQLite it goes on running and holds the write lock, so
   * every writer on that database waits (one statement was seen holding it for ten minutes).
   * A write outside a transaction that timed out here may still be applied, so it fails with
   * `UnknownError`, which Effect does not mark retryable; a timed-out read fails with
   * `StatementTimeoutError`.
   */
  readonly statementTimeout?: Duration.Input | undefined;
  /** How long the worker keeps a transaction before it rolls it back: 30 seconds unless set, at most 5 minutes. */
  readonly transactionTimeout?: Duration.Input | undefined;
  /** Renames identifiers in statements, as Effect's own drivers do. */
  readonly transformQueryNames?: ((name: string) => string) | undefined;
  /** Renames the columns of result rows, as Effect's own drivers do. */
  readonly transformResultNames?: ((name: string) => string) | undefined;
  /**
   * How long `layer` waits for a database that cannot be reached yet, asking with a read that
   * changes nothing, again a second after each failure or five seconds without an answer. What is
   * built on the client, such as the tables a worker makes at its start, then waits too. Omitted,
   * it does not ask. It waits for every failure Effect marks retryable, a connection that cannot be
   * opened among them, so a wrong setting of one is reported that much later. Any other failure,
   * and a database still away after that time, is left to the first real statement to report.
   */
  readonly waitAtStart?: Duration.Input | undefined;
}

// Each client needs its own transaction service, as each of Effect's drivers has.
let clients = 0;

/**
 * A `SqlClient` whose statements are calls to the `database` worker, with the selected SQL compiler.
 * `withTransaction` holds one worker transaction and always ends it: commit on success, rollback
 * on failure and on interruption. A commit that got no answer (a timeout, a lost connection) is
 * followed by a rollback; if that no longer finds the transaction, the commit may have run and
 * fails with `UnknownError`, which Effect does not mark retryable. Needs `Reactivity`; `layer`
 * provides it.
 */
export const make = (options: Options = {}) =>
  Effect.gen(function* makeSqlClient() {
    // Statements must not require IIIWorker, so the client keeps the worker it was built with.
    const worker = yield* Effect.context<IIIWorker>();
    clients += 1;
    const transactionService = Context.Service<
      SqlClient.TransactionConnection,
      SqlClient.TransactionConnection.Service
    >(`iii-effect-adapters/SqlClient/Transaction/${clients}`);
    const onWorker = <A>(effect: Effect.Effect<A, CallFailed, IIIWorker>) =>
      Effect.provide(effect, worker);
    const db =
      options.connection === undefined ? {} : { db: options.connection };
    const transactionMs =
      options.transactionTimeout === undefined
        ? undefined
        : Duration.toMillis(options.transactionTimeout);
    const { commit, connection, inTransaction, rollback } = makeStatements(
      onWorker,
      options
    );

    const transactions = new WeakMap<SqlConnection.Connection, Transaction>();
    const transactionOf = (conn: SqlConnection.Connection) => {
      const transaction = transactions.get(conn);
      return transaction === undefined
        ? Effect.die(
            new Error("not a connection of a database worker transaction")
          )
        : Effect.succeed(transaction);
    };

    // SQLite has one writer. This client's transactions take turns here instead of failing on the
    // worker's busy timeout against each other; other clients still contend with them.
    const postgres = options.dialect === "postgres";
    const permit = postgres ? undefined : yield* Semaphore.make(1);
    const begin = (
      restore: <A, E, R>(
        effect: Effect.Effect<A, E, R>
      ) => Effect.Effect<A, E, R>
    ) =>
      Effect.gen(function* beginTransaction() {
        if (permit !== undefined) {
          yield* restore(Semaphore.takeScoped(permit, 1));
        }
        // On SQLite serializable is BEGIN IMMEDIATE: the write lock up front, not a failed upgrade later.
        const { transaction } = yield* onWorker(
          call(Database.beginTransaction, {
            ...db,
            isolation: "serializable",
            ...(transactionMs === undefined
              ? {}
              : { timeout_ms: transactionMs }),
          })
        ).pipe(Effect.mapError(Database.toSqlError));
        const { id } = transaction;
        const state: Transaction = { doomed: false, id, open: true };
        // Ended whatever happens: an open transaction holds SQLite's write lock until its deadline.
        yield* Effect.addFinalizer(() => Effect.ignore(rollback(state)));
        const conn = inTransaction(state);
        transactions.set(conn, state);
        return conn;
      });

    const system = postgres ? "postgresql" : "sqlite";
    const spanAttributes: readonly (readonly [string, unknown])[] =
      options.connection === undefined
        ? [["db.system.name", system]]
        : [
            ["db.system.name", system],
            ["db.namespace", options.connection],
          ];

    const withTransaction = SqlClient.makeWithTransaction({
      acquireConnection: begin,
      // Begun by acquireConnection, which needs the transaction's id to build the connection.
      begin: () => Effect.void,
      commit: (conn) => Effect.flatMap(transactionOf(conn), commit),
      onCommitFailure: (conn) => Effect.flatMap(transactionOf(conn), rollback),
      rollback: (conn) => Effect.flatMap(transactionOf(conn), rollback),
      rollbackSavepoint: (conn) =>
        Effect.flatMap(transactionOf(conn), (transaction) =>
          Effect.sync(() => {
            transaction.doomed = true;
          })
        ),
      savepoint: () =>
        options.nested === "join"
          ? Effect.void
          : Effect.fail(
              unsupported(
                'a nested withTransaction needs SAVEPOINT, which the database worker refuses; see the `nested: "join"` option',
                "savepoint"
              )
            ),
      spanAttributes,
      transactionService,
    });

    const client = yield* SqlClient.make({
      acquirer: Effect.succeed(connection),
      // A statement is one call: there is nothing to lease, so no scope to open.
      borrower: (use) => use(connection),
      compiler: postgres
        ? postgresCompiler(options.transformQueryNames)
        : Statement.makeCompilerSqlite(options.transformQueryNames),
      driver: "iii-database",
      spanAttributes,
      transactionService,
      transformRows:
        options.transformResultNames === undefined
          ? undefined
          : Statement.defaultTransforms(options.transformResultNames).array,
    });
    // `make` would run transactions as SQL statements; the worker's are calls of their own.
    return Object.assign(client, { withTransaction });
  });

const mayPass = (failure: Cause.TimeoutError | SqlError.SqlError) =>
  failure._tag === "TimeoutError" || failure.isRetryable;

const untilReachable = (wait: Duration.Input) =>
  Effect.gen(function* waitForDatabase() {
    const sql = yield* SqlClient.SqlClient;
    let asked = 0;
    const answered = yield* sql`SELECT 1 AS reachable`.pipe(
      Effect.timeout("5 seconds"),
      Effect.tapError((failure) => {
        asked += 1;
        return asked === 1 && mayPass(failure)
          ? Effect.logWarning(
              `the database cannot be reached yet: waiting for it up to ${Duration.format(Duration.fromInputUnsafe(wait))}`
            )
          : Effect.void;
      }),
      Effect.retry({
        schedule: Schedule.spaced("1 second"),
        while: mayPass,
      }),
      Effect.isSuccess,
      Effect.timeoutOption(wait)
    );
    if (asked > 0 && Option.getOrElse(answered, () => false)) {
      yield* Effect.logInfo("the database can be reached now");
    }
  });

/**
 * `SqlClient` on the engine's `database` worker, for the worker connection from `iii-effect`'s
 * `layer`; it provides the `Reactivity` that `SqlClient` needs, as Effect's own drivers do.
 *
 * What differs from a local SQLite driver:
 * - Set dialect to "postgres" for a PostgreSQL connection. Its transactions can overlap and use
 *   SERIALIZABLE. Record helpers bind strings as text, so use explicit casts in tagged SQL
 *   for UUIDs and other non-text columns. Retry the entire transaction on serialization failure, never a single statement.
 * - No savepoints: a nested transaction cannot roll back part of the work (see `nested`).
 * - No cursor: every select arrives as one message, and `.stream` replays a result already in
 *   memory. SQLite integers above 2^53 lose precision on read: JSON carries them as numbers.
 * - Rows arrive as objects: `.values` fails where columns share a name or a write returns more
 *   than one column, since their order is lost. A column declared `JSON` returns objects and
 *   arrays parsed, not as text. On SQLite bytes are stored as base64 TEXT, not BLOB (see `toParam`).
 * - No timeout stops a statement in the worker, neither `call`'s nor the worker's `timeout_ms`
 *   (see `statementTimeout`). On SQLite it goes on running and holds the write lock, so every
 *   writer on that database waits for it.
 * - A write or commit whose outcome is not known (its call got no answer) fails with an
 *   `UnknownError` that says it may have been applied: read the data back and check before
 *   deciding to run it again.
 * - A `withTransaction` whose begin got no answer may have opened a transaction in the worker,
 *   and its id came only in that answer: nothing can roll it back, since the worker neither lists
 *   open transactions nor takes an id from the caller. It holds SQLite's write lock until its
 *   deadline (`transactionTimeout`, 30 seconds unless set), and until then every write on that
 *   database fails with `LockTimeoutError` after the busy timeout. The begin itself fails with
 *   `StatementTimeoutError`, which Effect marks retryable; a retry succeeds once the deadline passed.
 * - On SQLite only this client's transactions wait for each other. While this client holds a transaction,
 *   its own plain writes (and every other client's) wait at most SQLite's 5-second busy timeout
 *   for it, then fail with `LockTimeoutError`. `BeginTransaction` is ignored: every transaction is
 *   IMMEDIATE.
 * - `reserve` is not one session: each statement is its own call, so temporary tables and
 *   `last_insert_rowid()` do not carry over, and a PRAGMA lands on whichever pooled connection
 *   ran it, where it stays for later statements of any caller. Only a transaction pins one.
 */
export const layer = (
  options: Options = {}
): Layer.Layer<SqlClient.SqlClient, never, IIIWorker> => {
  const { waitAtStart } = options;
  const client = make(options);
  return Layer.effect(
    SqlClient.SqlClient,
    waitAtStart === undefined
      ? client
      : Effect.tap(client, (sql) =>
          Effect.provideService(
            untilReachable(waitAtStart),
            SqlClient.SqlClient,
            sql
          )
        )
  ).pipe(Layer.provide(Reactivity.layer));
};
