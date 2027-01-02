// A write that goes out with the last lease check of a transaction, in front of it.
// It is a statement and a judgement of its rows, never an effect: nothing it says could
// reach the database behind that check.
import { Option, Schema } from "effect";
import { constUndefined } from "effect/Function";
import type { SqlClient, SqlError } from "effect/sql";

import { unexpected } from "./questions.ts";
import type { Statements } from "./questions.ts";

export interface LastWrite<E = never> {
  readonly statement: (sql: SqlClient.SqlClient) => Statements[number];
  /** Why these rows end the transaction, if they do. */
  readonly refusal: (
    rows: readonly object[] | undefined
  ) => E | SqlError.SqlError | undefined;
}

/** With `row` PostgreSQL's answer has to have that form, whether or not `refuses` looks. */
export const lastWrite = <Row = unknown, E = never>(
  statement: LastWrite["statement"],
  row?: Schema.Codec<Row, unknown>,
  refuses: (rows: readonly Row[]) => E | undefined = constUndefined
): LastWrite<E> => {
  if (!row) {
    return { refusal: constUndefined, statement };
  }
  const decode = Schema.decodeUnknownOption(Schema.Array(row));
  return {
    statement,
    refusal: (rows) =>
      Option.match(decode(rows), { onNone: unexpected, onSome: refuses }),
  };
};
