// Row security could hide an attempt from the role that reads it, so the store refuses when it
// is on for that role. A superuser bypasses it, so these run as an ordinary role.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { afterAll, test } from "vitest";

import { watchExclusions } from "../src/grants/exclusions.ts";
import { GrantUnavailable } from "../src/grants/fence.ts";
import { arrangeRouting, onCopy } from "./support/grant-routing.ts";
import { startPostgres } from "./support/pglite.ts";

const template = await startPostgres();
afterAll(async () => {
  await template.close();
});

for (const table of ["watch_grant_attempts", "watch_grant_feed"] as const) {
  test(`the feed refuses when row security is on for ${table}`, async () => {
    await onCopy(
      template,
      Effect.gen(function* rowSecurity() {
        const sql = yield* SqlClient.SqlClient;
        const routing = yield* arrangeRouting();
        const lease = routing.lease();
        yield* sql`CREATE ROLE grant_reader`;
        yield* sql`GRANT ALL ON ALL TABLES IN SCHEMA public TO grant_reader`;
        const read = sql.withTransaction(
          Effect.gen(function* asReader() {
            yield* sql`SET LOCAL ROLE grant_reader`;
            yield* sql`SELECT 1 FROM gateway_route_state WHERE pool = ${lease.pool} FOR UPDATE`;
            return yield* watchExclusions(lease);
          })
        );
        assert.deepEqual(yield* read, []);
        yield* sql`ALTER TABLE ${sql.literal(table)} ENABLE ROW LEVEL SECURITY`;
        yield* sql`CREATE POLICY everything ON ${sql.literal(table)} USING (true) WITH CHECK (true)`;
        // The role can still read the table (this fails on a permission error), so the refusal
        // below is row security's.
        yield* sql.withTransaction(
          Effect.gen(function* direct() {
            yield* sql`SET LOCAL ROLE grant_reader`;
            return yield* sql`SELECT 1 FROM ${sql.literal(table)}`;
          })
        );
        const failure = yield* Effect.flip(read);
        assert.ok(failure instanceof GrantUnavailable);
        assert.equal(failure.reason, "store");
      })
    );
  });
}
