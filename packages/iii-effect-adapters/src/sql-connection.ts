// The connections of the `database` worker's SqlClient: where each statement goes (read or write,
// plain or in a transaction), and how a transaction ends, its unanswered commit included.
import { Duration, Effect, Predicate, Stream } from "effect";
import { SqlError } from "effect/sql";
import type { SqlConnection } from "effect/sql";
import { call } from "iii-effect";
import type { CallFailed, IIIWorker } from "iii-effect";

import * as Database from "./database.ts";

/** A `SqlError` for what the worker cannot do, with no call behind it. */
export const unsupported = (message: string, operation: string) =>
  new SqlError.SqlError({
    reason: new SqlError.UnknownError({ cause: undefined, message, operation }),
  });

// `database::query` refuses writes, so what plainly reads goes there and everything else to
// `execute`, which returns a SELECT's rows too. A read misjudged here is sent again as a write.
// A PRAGMA that writes is refused before it runs, so it costs a second call, never a second run.
const readStart =
  /^\s*(?:(?:--[^\n]*\n|\/\*[\s\S]*?\*\/)\s*)*(?<verb>select|with|values|explain|pragma)\b/iu;
const writeWord = /\b(?:insert|update|delete|replace|create|drop|alter)\b/iu;
const isRead = (sql: string): boolean => {
  const match = readStart.exec(sql);
  return (
    match !== null &&
    !(match.groups?.verb?.toLowerCase() === "with" && writeWord.test(sql))
  );
};

const asSqlError = (failed: CallFailed | SqlError.SqlError) =>
  SqlError.isSqlError(failed) ? failed : Database.toSqlError(failed);

type Transform =
  | (<A extends object>(rows: readonly A[]) => readonly A[])
  | undefined;

/** Where a connection's statements go: to the database, or into one open transaction. */
interface Target {
  readonly dialect?: "postgres" | "sqlite" | undefined;
  readonly read: (
    sql: string,
    params: readonly unknown[]
  ) => Effect.Effect<Database.ReadResult, CallFailed>;
  readonly write: (
    sql: string,
    params: readonly unknown[]
  ) => Effect.Effect<Database.WriteResult, CallFailed>;
  readonly writeFailed: (failed: CallFailed) => SqlError.SqlError;
}

const makeConnection = (target: Target): SqlConnection.Connection => {
  const run = (sql: string, params: readonly unknown[]) => {
    const encoded = params.map((value) =>
      target.dialect === "postgres" && Predicate.isBigInt(value)
        ? value.toString()
        : Database.toParam(value)
    );
    const write = Effect.mapError(
      target.write(sql, encoded),
      target.writeFailed
    );
    const result: Effect.Effect<
      Database.ReadResult | Database.WriteResult,
      SqlError.SqlError
    > = isRead(sql)
      ? Effect.catchIf(
          target.read(sql, encoded),
          Database.isReadOnly,
          () => write
        ).pipe(Effect.mapError(asSqlError))
      : write;
    return result.pipe(
      Effect.flatMap((out) =>
        "truncated" in out && out.truncated
          ? Effect.fail(
              unsupported(
                "the result has more rows than maxRows allows",
                "query"
              )
            )
          : Effect.succeed(out)
      )
    );
  };
  const rows = (
    sql: string,
    params: readonly unknown[],
    transform: Transform
  ) =>
    Effect.map(run(sql, params), (out) => {
      const found = "rows" in out ? Database.rowsOf(out) : out.returned_rows;
      return transform === undefined ? found : transform(found);
    });
  // Rows arrive as objects: columns sharing a name keep only the last value, and a write's rows
  // have their keys sorted by name. Positions built from those would be wrong, so they fail.
  const values = (sql: string, params: readonly unknown[]) =>
    Effect.flatMap(run(sql, params), (out) => {
      if ("rows" in out) {
        const names = out.columns.map((column) => column.name);
        return new Set(names).size === names.length
          ? Effect.succeed(
              Database.rowsOf(out).map((row) => names.map((name) => row[name]))
            )
          : Effect.fail(
              unsupported(
                "result columns share a name and the database worker keeps only the last; alias them",
                "values"
              )
            );
      }
      return out.returned_rows.some((row) => Object.keys(row).length > 1)
        ? Effect.fail(
            unsupported(
              "the database worker returns a write's rows without their column order; read them as objects",
              "values"
            )
          )
        : Effect.succeed(out.returned_rows.map((row) => Object.values(row)));
    });
  return {
    execute: rows,
    executeRaw: run,
    // The worker has no cursor: the whole result arrives in one message, then streams from memory.
    executeStream: (sql, params, transform) =>
      Stream.fromIterableEffect(rows(sql, params, transform)),
    executeUnprepared: rows,
    executeValues: values,
    executeValuesUnprepared: values,
  };
};

/** One open worker transaction; `doomed` once a joined inner level failed. */
export interface Transaction {
  readonly id: string;
  open: boolean;
  doomed: boolean;
}

const ended = (transaction: Transaction) =>
  Effect.sync(() => {
    transaction.open = false;
  });

/** Which worker connection statements use, and how long each may take. */
interface StatementOptions {
  readonly dialect?: "postgres" | "sqlite" | undefined;
  readonly connection?: string | undefined;
  readonly maxRows?: number | undefined;
  readonly statementTimeout?: Duration.Input | undefined;
}

/** Runs a call on the worker the client was built with. */
type OnWorker = <A>(
  effect: Effect.Effect<A, CallFailed, IIIWorker>
) => Effect.Effect<A, CallFailed>;

/**
 * The plain connection, the connection of one open transaction, and the calls that end a
 * transaction. Rollback is idempotent and treats a transaction the worker no longer knows as
 * rolled back; a commit that got no answer ends as described on `make` in `sql-client.ts`.
 */
export const makeStatements = (
  onWorker: OnWorker,
  options: StatementOptions
) => {
  const db = options.connection === undefined ? {} : { db: options.connection };
  const maxRows =
    options.maxRows === undefined ? {} : { max_rows: options.maxRows };
  const bounded =
    options.statementTimeout === undefined
      ? {}
      : { timeout: options.statementTimeout };
  const timeoutMs =
    options.statementTimeout === undefined
      ? {}
      : {
          timeout_ms: Duration.toMillis(options.statementTimeout),
        };

  const connection = makeConnection({
    dialect: options.dialect,
    read: (sql, params) =>
      onWorker(
        call(
          Database.query,
          { ...db, ...maxRows, ...timeoutMs, params, sql },
          bounded
        )
      ),
    write: (sql, params) =>
      onWorker(call(Database.execute, { ...db, params, sql }, bounded)),
    // No timeout stops the statement in the worker, and no transaction can undo it.
    writeFailed: (failed) =>
      Database.isAnswered(failed)
        ? Database.toSqlError(failed)
        : Database.toUnknownOutcome(failed),
  });

  // A failed postgres statement aborts its whole transaction. Even if the caller catches the
  // error, COMMIT would silently roll back. End the transaction explicitly in that case.
  const inTransaction = (transaction: Transaction) => {
    const { id } = transaction;
    const onFailure = () =>
      Effect.sync(() => {
        if (options.dialect === "postgres") {
          transaction.doomed = true;
        }
      });
    return makeConnection({
      dialect: options.dialect,
      read: (sql, params) =>
        onWorker(
          call(
            Database.transactionQuery,
            { params, sql, transaction_id: id },
            bounded
          )
        ).pipe(Effect.onError(onFailure)),
      write: (sql, params) =>
        onWorker(
          call(
            Database.transactionExecute,
            { params, sql, transaction_id: id },
            bounded
          )
        ).pipe(Effect.onError(onFailure)),
      // The failure rolls the transaction back, which waits for the statement in the worker.
      writeFailed: Database.toSqlError,
    });
  };

  // A transaction the worker no longer knows is already rolled back.
  const rollback = (transaction: Transaction) =>
    transaction.open
      ? onWorker(
          call(Database.rollbackTransaction, {
            transaction_id: transaction.id,
          })
        ).pipe(
          Effect.catchIf(Database.isGone, () => Effect.void),
          Effect.mapError(Database.toSqlError),
          Effect.andThen(ended(transaction))
        )
      : Effect.void;
  // A commit that got no answer may have run. Only a rollback that still finds the transaction
  // proves it did not; otherwise the caller must not take the failure as safe to retry.
  const unanswered = (transaction: Transaction, failed: CallFailed) =>
    onWorker(
      call(Database.rollbackTransaction, { transaction_id: transaction.id })
    ).pipe(
      Effect.matchEffect({
        onFailure: (again) =>
          Effect.andThen(
            Database.isGone(again) ? ended(transaction) : Effect.void,
            Effect.fail(Database.toUnknownOutcome(failed))
          ),
        onSuccess: () =>
          Effect.andThen(
            ended(transaction),
            Effect.fail(Database.toSqlError(failed))
          ),
      })
    );
  const commit = (transaction: Transaction) =>
    transaction.doomed
      ? Effect.andThen(
          rollback(transaction),
          Effect.fail(
            unsupported(
              options.dialect === "postgres"
                ? "a statement or nested transaction failed, so the whole transaction rolled back"
                : "a joined inner transaction failed, so the whole transaction rolled back",
              "commit"
            )
          )
        )
      : onWorker(
          call(Database.commitTransaction, { transaction_id: transaction.id })
        ).pipe(
          Effect.catchIf(
            (failed) => !Database.isAnswered(failed),
            (failed) => unanswered(transaction, failed)
          ),
          Effect.mapError(asSqlError),
          Effect.andThen(ended(transaction))
        );

  return { commit, connection, inTransaction, rollback };
};
