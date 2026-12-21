// Verify the scope installed by init before Pools can acquire a new row.
import { PgClient } from "@effect/sql-pg";
import { Effect, Exit } from "effect";

import { aliases } from "../../../watch/src/aliases.ts";
import { address } from "./address.ts";

const matches = async () => {
  const database = PgClient.layer({
    url: address(process.env.POOL_DATABASE_URL_FILE),
    maxConnections: 1,
    connectTimeout: "3 seconds",
    startupParameters: { statement_timeout: "3000" },
  });
  const result = await Effect.runPromiseExit(
    aliases.pipe(Effect.provide(database))
  );
  return Exit.isSuccess(result);
};

if (process.argv.length === 2 && (await matches().catch(() => false))) {
  console.log("Pool scope verified.");
} else {
  console.error("Check the pool name, Watch login and original alias file.");
  process.exitCode = 1;
}
