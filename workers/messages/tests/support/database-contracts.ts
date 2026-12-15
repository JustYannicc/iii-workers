// The `database` worker's functions as iii-effect-adapters' SqlClient calls them
// (packages/iii-effect-adapters/src/database.ts, which the package does not export): the same ids
// and wire forms, for the stand-in in postgres.ts to serve.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

const Db = { db: Schema.optionalKey(Schema.String) };
const Params = Schema.Array(Schema.Unknown);
const Cells = Schema.Record(Schema.String, Schema.Unknown);
const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

const Read = Schema.Struct({
  columns: Schema.Array(
    Schema.Struct({ name: Schema.String, type: Schema.String })
  ),
  row_count: Count,
  rows: Schema.Array(Cells),
  truncated: Schema.Boolean,
});

const Write = Schema.Struct({
  affected_rows: Count,
  last_insert_id: Schema.optionalKey(Schema.NullOr(Schema.String)),
  returned_rows: Schema.Array(Cells),
});

export const query = defineFunction({
  description: "Run a read-only SQL query and return the result rows.",
  id: "database::query",
  input: Schema.Struct({
    ...Db,
    max_rows: Schema.optionalKey(Count),
    params: Params,
    sql: Schema.String,
    timeout_ms: Schema.optionalKey(Count),
  }),
  output: Read,
});

export const execute = defineFunction({
  description:
    "Run a write statement; RETURNING rows come back in returned_rows.",
  id: "database::execute",
  input: Schema.Struct({ ...Db, params: Params, sql: Schema.String }),
  output: Write,
});

export const beginTransaction = defineFunction({
  description: "Open an interactive transaction.",
  id: "database::beginTransaction",
  input: Schema.Struct({
    ...Db,
    isolation: Schema.optionalKey(Schema.String),
    timeout_ms: Schema.optionalKey(Count),
  }),
  output: Schema.Struct({
    transaction: Schema.Struct({
      expires_at: Schema.String,
      id: Schema.String,
    }),
  }),
});

const InTransaction = Schema.Struct({
  params: Params,
  sql: Schema.String,
  transaction_id: Schema.String,
});

export const transactionQuery = defineFunction({
  description: "Query rows inside an open transaction.",
  id: "database::transactionQuery",
  input: InTransaction,
  output: Read,
});

export const transactionExecute = defineFunction({
  description: "Execute a write inside an open transaction.",
  id: "database::transactionExecute",
  input: InTransaction,
  output: Write,
});

const TransactionId = Schema.Struct({ transaction_id: Schema.String });

export const commitTransaction = defineFunction({
  description: "Commit an open SQL transaction.",
  id: "database::commitTransaction",
  input: TransactionId,
  output: Schema.Struct({ committed: Schema.Boolean }),
});

export const rollbackTransaction = defineFunction({
  description: "Roll back an open SQL transaction.",
  id: "database::rollbackTransaction",
  input: TransactionId,
  output: Schema.Struct({ rolled_back: Schema.Boolean }),
});
