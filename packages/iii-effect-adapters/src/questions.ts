// Questions that travel together. Each statement alone costs a round trip, and a
// transaction that asks one after the other holds its locks for all of them.
// PostgreSQL runs the statements of a packet in the order they were sent, each with
// the locks, the waits and, at READ COMMITTED, the snapshot it would have had alone.
import { Effect, Schema } from "effect";
import { SqlClient, SqlError } from "effect/sql";
import type { Statement } from "effect/sql";

export type Statements = readonly Statement.Statement<object>[];
/** The rows of each statement, in the order they were asked. */
export type Answers = readonly (readonly object[])[];

/** PostgreSQL's answer is not what was asked for. It never says what it was. */
export const unexpected = () =>
  new SqlError.SqlError({
    reason: new SqlError.UnknownError({
      cause: undefined,
      message: "An answer has another form than asked for",
      operation: "decode",
    }),
  });

interface Asked<A, E, R> {
  readonly statements: Statements;
  /** What the rows mean. Reading them can come later, or never. */
  readonly answer: (answers: Answers) => Effect.Effect<A, E, R>;
  /** Told when the packet failed, for a question that guessed something. */
  readonly failed?: ((error: SqlError.SqlError) => void) | undefined;
}

/** Made anew each time it is asked, so askers side by side share nothing. */
export type Questions<A, E = never, R = never> = (
  sql: SqlClient.SqlClient
) => Asked<A, E, R>;

/** One statement, the form of its rows, and what they mean. */
export const question = <Row, A, E, R>(
  statement: (sql: SqlClient.SqlClient) => Statements[number],
  row: Schema.Codec<Row, unknown>,
  answer: (rows: readonly Row[]) => Effect.Effect<A, E, R>
): Questions<A, E | SqlError.SqlError, R> => {
  const decode = Schema.decodeUnknownEffect(Schema.Array(row));
  return (sql) => ({
    statements: [statement(sql)],
    answer: ([rows]) =>
      decode(rows).pipe(Effect.mapError(unexpected), Effect.flatMap(answer)),
  });
};

/** One statement whose rows say nothing. */
export const statement =
  (ask: (sql: SqlClient.SqlClient) => Statements[number]): Questions<void> =>
  (sql) => ({ statements: [ask(sql)], answer: () => Effect.void });

/**
 * Both in one packet. The first answer is read first, so its refusal counts first. But
 * if PostgreSQL refuses any statement, every answer of the packet is lost. So a statement
 * may only travel along if it can't be refused for a reason an earlier one would have
 * answered.
 */
export const both =
  <A, E, R, B, E2, R2>(
    first: Questions<A, E, R>,
    second: Questions<B, E2, R2>
  ): Questions<readonly [A, B], E | E2, R | R2> =>
  (sql) => {
    const one = first(sql);
    const two = second(sql);
    const split = one.statements.length;
    return {
      statements: [...one.statements, ...two.statements],
      answer: (answers) =>
        Effect.gen(function* readBoth() {
          const a = yield* one.answer(answers.slice(0, split));
          return [a, yield* two.answer(answers.slice(split))] as const;
        }),
      failed: (error) => {
        one.failed?.(error);
        two.failed?.(error);
      },
    };
  };

/** The same questions, with something else made of their answer. */
export const answering =
  <A, E, R, B>(
    questions: Questions<A, E, R>,
    map: (answer: A) => B
  ): Questions<B, E, R> =>
  (sql) => {
    const { answer, failed, statements } = questions(sql);
    return {
      failed,
      statements,
      answer: (answers) => Effect.map(answer(answers), map),
    };
  };

export const nothing: Questions<void> = () => ({
  statements: [],
  answer: () => Effect.void,
});

/** Asked with the others, but read only by whoever needs it, if anybody does. */
export const unread =
  <A, E, R>(questions: Questions<A, E, R>): Questions<Effect.Effect<A, E, R>> =>
  (sql) => {
    const { answer, failed, statements } = questions(sql);
    return {
      failed,
      statements,
      answer: (answers) => Effect.succeed(answer(answers)),
    };
  };

/**
 * `second` needs a name that only `first` finds out. Both go out together with the
 * name found last time, and that answer counts only if `first` finds the same name
 * again. Otherwise `second` is asked once more, with the right one. Keep the
 * questions, or there never is a last time.
 *
 * A statement may only travel along if it can't be refused for a reason an earlier one
 * would have answered, and `second` breaks that rule: what it names may be gone, which
 * `first` would have said. So use this only where every refusal is the same to whoever
 * hears of it, and ask one after the other anywhere else.
 */
export const named = <E, R, A, E2, R2>(
  first: Questions<string, E, R>,
  second: (name: string) => Questions<A, E2, R2>
): Questions<A, E | E2 | SqlError.SqlError, R | R2 | SqlClient.SqlClient> => {
  let known: string | undefined;
  return (sql) => {
    const guess = known;
    const one = first(sql);
    const two = guess === undefined ? undefined : second(guess)(sql);
    const split = one.statements.length;
    return {
      statements: [...one.statements, ...(two?.statements ?? [])],
      answer: (answers) =>
        Effect.gen(function* readNamed() {
          const name = yield* one.answer(answers.slice(0, split));
          if (two && name === guess) {
            return yield* two.answer(answers.slice(split));
          }
          known = name;
          return yield* ask(second(name));
        }),
      // What it named may be gone, and a statement that asks there fails the packet.
      // That one transaction is refused, and the next one finds out anew.
      failed: (error) => {
        known = undefined;
        one.failed?.(error);
        two?.failed?.(error);
      },
    };
  };
};

/** Asks now, in one round trip: `sql.batch` with its answers read. It checks no lease, and
 * outside a transaction a write is saved even if its answer refuses. */
export const ask = <A, E, R>(questions: Questions<A, E, R>) =>
  Effect.gen(function* askTogether() {
    const sql = yield* SqlClient.SqlClient;
    const { statements, answer, failed } = questions(sql);
    return yield* answer(
      yield* sql
        .batch(statements)
        .pipe(Effect.tapError((error) => Effect.sync(() => failed?.(error))))
    );
  });
