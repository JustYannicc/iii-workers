import { PgClient } from "@effect/sql-pg";
import { Cause, Effect, Exit, Option } from "effect";
import { SqlClient } from "effect/sql";
import { managedSession } from "iii-effect-adapters/managed-postgres";
import { privateSql } from "iii-effect-adapters/private-sql";

import { address } from "./address.ts";
import { initialize, upgradeGrants } from "./initialize.ts";
import { grantRestartCoverage, linkWorker } from "./permissions.ts";
import { enrollmentSetup } from "./rebaseline.ts";

const operation = (command: string) => {
  if (command === "init") {
    return initialize;
  }
  if (command === "grant-restart-coverage") {
    return grantRestartCoverage;
  }
  return command === "migrate-grants" ? upgradeGrants : linkWorker(command);
};

const run = async (command: string) => {
  const setup =
    command === "rebaseline-enrollment" ? enrollmentSetup() : undefined;
  // Startup grants have 15 s and enrollment recovery has 30 s, including startup.
  const offline =
    command === "init" ||
    command === "migrate-grants" ||
    command === "grant-restart-coverage";
  const onlineBudgetMs = setup ? 23_000 : 9000;
  const budgetMs = offline ? 120_000 : onlineBudgetMs;
  const database = managedSession(PgClient, budgetMs, {
    url: setup?.url ?? address(process.env.POOL_DATABASE_URL_FILE),
    connectTimeout: "5 seconds",
    startupParameters: {
      default_transaction_isolation: "read committed",
      lock_timeout: "5000",
      statement_timeout: "30000",
      transaction_timeout: String(budgetMs),
      idle_in_transaction_session_timeout: "10000",
    },
  });
  const program = SqlClient.SqlClient.use((sql) =>
    sql.withTransaction(
      Effect.gen(function* applySetup() {
        return yield* setup?.operation ?? operation(command);
      })
    )
  );
  const result = await Effect.runPromiseExit(
    program.pipe(Effect.provide(database), privateSql)
  );
  if (Exit.isSuccess(result)) {
    return result.value ?? "complete";
  }
  const error = Option.getOrUndefined(Cause.findErrorOption(result.cause));
  if (error === "held") {
    console.error(
      "Reconcile held grants without a pool before starting any writer."
    );
  }
  if (error === "restart_claim") {
    console.error(
      "Run grant-restart-coverage as pool_writer, then rerun init."
    );
  }
  if (error === "restart_claim_missing") {
    console.error("Restore public.gateway_usage_writer before rerunning init.");
  }
  if (error === "restart_claim_permissions") {
    console.error(
      "Remove excessive pool_ledger privileges on public.gateway_usage_writer before rerunning init."
    );
  }
  return null;
};

const [command] = process.argv.slice(2);
if (
  process.argv.length !== 3 ||
  command === undefined ||
  ![
    "init",
    "migrate-grants",
    "rebaseline-enrollment",
    "grant-enrollment",
    "link-enrollment",
    "grant-sampling",
    "grant-restart-coverage",
  ].includes(command)
) {
  console.error(
    "Choose init, migrate-grants, grant-enrollment, link-enrollment, grant-sampling, grant-restart-coverage or rebaseline-enrollment."
  );
  process.exitCode = 2;
} else {
  const result = await run(command).catch(() => null);
  if (result === "verified") {
    console.error("Enrollment is already verified.");
    process.exitCode = 1;
  } else if (result === "denied") {
    console.error("Enrollment rebaseline refused.");
    process.exitCode = 1;
  } else if (result === null) {
    console.error(
      `${command} failed. Check the private files, database role and prerequisites.`
    );
    process.exitCode = 1;
  } else {
    console.log(
      result === "already_available"
        ? "Restart coverage is already available."
        : `${command} complete`
    );
  }
}
