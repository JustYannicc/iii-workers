// Read only the live lease belonging to the task's own protected owner file.
import { PgClient } from "@effect/sql-pg";
import { Effect, Exit } from "effect";
import { lookup } from "iii-effect-adapters/generation";

import { address, privateFile } from "./address.ts";
import { generationFailure } from "./generation-failure.ts";

const current = async () => {
  const pool = process.env.POOL_NAME;
  if (pool === undefined || !pool.trim() || process.argv.length !== 2) {
    return { code: 1 };
  }
  const owner = privateFile(process.env.POOL_OWNER_FILE, 128);
  if (!owner) {
    return { code: 1 };
  }
  const database = PgClient.layer({
    url: address(process.env.POOL_DATABASE_URL_FILE),
    maxConnections: 1,
    connectTimeout: "3 seconds",
    startupParameters: { statement_timeout: "3000" },
  });
  const result = await Effect.runPromiseExit(
    lookup(pool, owner).pipe(Effect.provide(database))
  );
  return Exit.isSuccess(result)
    ? { generation: result.value.generation }
    : { code: generationFailure(result.cause) };
};

const result = await current().catch(() => ({ code: 1 }));
if ("code" in result) {
  console.error("No verified live generation for this task.");
  process.exitCode = result.code;
} else {
  console.log(result.generation);
}
