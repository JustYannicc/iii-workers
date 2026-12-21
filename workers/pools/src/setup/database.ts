import { PgClient } from "@effect/sql-pg";
import { Cause, Effect, Exit, Option } from "effect";
import { SqlClient } from "effect/sql";

import { address } from "./address.ts";
import { initialize, upgradeGrants } from "./initialize.ts";
import { linkWorker } from "./permissions.ts";

const operation = (command: string) => {
  if (command === "init") {
    return initialize;
  }
  return command === "migrate-grants" ? upgradeGrants : linkWorker(command);
};

const run = async (command: string) => {
  const database = PgClient.layer({
    url: address(process.env.POOL_DATABASE_URL_FILE),
    maxConnections: 1,
    connectTimeout: "5 seconds",
    startupParameters: {
      default_transaction_isolation: "read committed",
      lock_timeout: "5000",
      statement_timeout: "30000",
      idle_in_transaction_session_timeout: "10000",
    },
  });
  const program = SqlClient.SqlClient.use((sql) =>
    sql.withTransaction(operation(command))
  );
  const result = await Effect.runPromiseExit(
    program.pipe(Effect.provide(database))
  );
  if (Exit.isSuccess(result)) {
    return true;
  }
  if (Option.getOrUndefined(Cause.findErrorOption(result.cause)) === "held") {
    console.error(
      "Reconcile held grants without a pool before starting any writer."
    );
  }
  return false;
};

const [command] = process.argv.slice(2);
if (
  process.argv.length !== 3 ||
  command === undefined ||
  ![
    "init",
    "migrate-grants",
    "grant-enrollment",
    "link-enrollment",
    "grant-sampling",
  ].includes(command)
) {
  console.error(
    "Choose init, migrate-grants, grant-enrollment, link-enrollment or grant-sampling."
  );
  process.exitCode = 2;
} else if (await run(command).catch(() => false)) {
  console.log(`${command} complete`);
} else {
  console.error(
    `${command} failed. Check the private files, database role and prerequisites.`
  );
  process.exitCode = 1;
}
