import { Effect, Stream } from "effect";
import { SqlClient, Statement } from "effect/sql";
import type { SqlConnection } from "effect/sql";

const unsupported = () => Effect.die("unexpected query");
const unexpectedFragment = () => {
  throw new Error("expected only bound values in report queries");
};

// Compile the report statements and supply the result rows in memory.
export const reportClient = (
  execute: SqlConnection.Connection["execute"],
  executeUnprepared: SqlConnection.Connection["executeUnprepared"] = unsupported
) => {
  const connection: SqlConnection.Connection = {
    execute,
    executeRaw: unsupported,
    executeStream: () => Stream.empty,
    executeUnprepared,
    executeValues: unsupported,
    executeValuesUnprepared: unsupported,
  };
  return SqlClient.make({
    acquirer: Effect.succeed(connection),
    compiler: Statement.makeCompiler({
      dialect: "pg",
      onCustom: unexpectedFragment,
      onIdentifier: unexpectedFragment,
      onRecordUpdate: unexpectedFragment,
      placeholder: (index) => `$${index}`,
    }),
    driver: "pg",
    spanAttributes: [],
  });
};
