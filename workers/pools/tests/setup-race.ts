import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { createLeaseTable } from "iii-effect-adapters/generation";

import { initialize } from "../src/setup/initialize.ts";
import type { prepare } from "./setup-logins.ts";

// Run the same transaction as init on two independent owner connections.
// Before it commits a real writer cannot create a table in public.
const install = SqlClient.SqlClient.use((sql) =>
  sql.withTransaction(initialize)
);
const start = createLeaseTable.pipe(
  Effect.catchIf(
    ({ reason }) => reason._tag === "AuthorizationError",
    () => Effect.void
  )
);

export const race = async (
  { run, query }: Awaited<ReturnType<typeof prepare>>,
  admin: string
) => {
  const round = async () => {
    const name = `setup_${randomBytes(10).toString("hex")}`;
    await query(admin, `CREATE DATABASE ${name} OWNER pool_owner`);
    try {
      const results = await Promise.allSettled([
        run("pool_owner", install, name),
        run("pool_owner", install, name),
        run("pool_writer", start, name),
      ]);
      for (const result of results) {
        if (result.status === "rejected") {
          throw result.reason;
        }
      }
      await run("pool_writer", createLeaseTable, name);
      const rows = await run(
        "pool_owner",
        SqlClient.SqlClient.use(
          (sql) => sql`SELECT tableowner FROM pg_tables
      WHERE tablename='pool_leases'`
        ),
        name
      );
      assert.deepEqual(rows, [{ tableowner: "pool_owner" }]);
    } finally {
      await query(admin, `DROP DATABASE ${name} WITH (FORCE)`);
    }
  };
  await Effect.runPromise(
    Effect.forEach(Array.from({ length: 12 }), () => Effect.promise(round), {
      concurrency: 1,
      discard: true,
    })
  );
  console.log(
    "12 fresh databases, competing initializers and writer lease creation checked."
  );
};
