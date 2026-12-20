// Set PROXY_TEST_PORT and PROXY_TEST_PASSWORD for a disposable loopback
// PostgreSQL with no gateway tables. No engine or provider is involved.
import "iii-effect/private";
import assert from "node:assert/strict";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";

import { proxyDatabase } from "./proxy-audit-live.ts";
import { proveManagedVault } from "./team-vault-runtime.ts";

await Effect.runPromise(
  Effect.gen(function* run() {
    const sql = yield* SqlClient.SqlClient;
    assert.deepEqual(
      yield* sql`SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename LIKE 'gateway_%'`,
      []
    );
    yield* proveManagedVault;
    console.log(
      "PASS vault admission, short lease refusal, in-flight swap and planned drain"
    );
  }).pipe(Effect.provide(proxyDatabase), Effect.timeout(30_000))
);
