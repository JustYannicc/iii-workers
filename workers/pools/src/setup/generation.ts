// Look at the current lease without a lock, or lock and inspect a retired writer's predecessor.
import { PgClient } from "@effect/sql-pg";
import { Effect, Exit } from "effect";
import { lookAt } from "iii-effect-adapters/lease-look";

import { address, privateFile } from "./address.ts";
import { generationFailure } from "./generation-failure.ts";
import { inspectPredecessor } from "./predecessor.ts";

const current = async () => {
  const pool = process.env.POOL_NAME;
  if (pool === undefined || !pool.trim()) {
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
  if (process.argv.length !== 2) {
    const generation = Number(process.argv[3]);
    if (
      process.argv.length !== 4 ||
      process.argv[2] !== "predecessor" ||
      !Number.isSafeInteger(generation) ||
      generation < 1 ||
      String(generation) !== process.argv[3]
    ) {
      return { code: 1 };
    }
    const result = await Effect.runPromiseExit(
      inspectPredecessor({ pool, owner, generation }).pipe(
        Effect.provide(database)
      )
    );
    return Exit.isSuccess(result)
      ? { output: result.value }
      : { code: generationFailure(result.cause) };
  }
  const result = await Effect.runPromiseExit(
    lookAt(pool, owner).pipe(Effect.provide(database))
  );
  return Exit.isSuccess(result)
    ? { output: result.value }
    : { code: generationFailure(result.cause) };
};

const result = await current().catch(() => ({ code: 1 }));
if ("code" in result) {
  console.error("No verified live generation for this task.");
  process.exitCode = result.code;
} else {
  console.log(result.output);
}
