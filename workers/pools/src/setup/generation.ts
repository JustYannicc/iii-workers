// Read only the live lease belonging to the task's own protected owner file.
import { PgClient } from "@effect/sql-pg";
import { Effect, Exit } from "effect";
import { lookup } from "iii-effect-adapters/generation";

import { address, privateFile } from "./address.ts";

const current = async () => {
  const pool = process.env.POOL_NAME;
  if (pool === undefined || pool === "" || process.argv.length !== 2) {
    return null;
  }
  const owner = privateFile(process.env.POOL_OWNER_FILE, 128);
  const database = PgClient.layer({
    url: address(process.env.POOL_DATABASE_URL_FILE),
    maxConnections: 1,
    connectTimeout: "3 seconds",
    startupParameters: { statement_timeout: "3000" },
  });
  const result = await Effect.runPromiseExit(
    lookup(pool, owner).pipe(Effect.provide(database))
  );
  return Exit.isSuccess(result) ? result.value.generation : null;
};

const generation = await current().catch(() => null);
if (generation === null) {
  console.error("No verified live generation for this task.");
  process.exitCode = 1;
} else {
  console.log(generation);
}
