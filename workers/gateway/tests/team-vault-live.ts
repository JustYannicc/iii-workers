// Set PROXY_TEST_PORT and PROXY_TEST_PASSWORD for a disposable loopback
// PostgreSQL with no gateway tables. No engine or provider is involved.
// Run separately with no argument, --renewal-refused and --frozen. Each
// case starts a different pool, so each needs a fresh database.
import "iii-effect/private";
import assert from "node:assert/strict";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";

import { proxyDatabase } from "./proxy-audit-live.ts";
import { takeover } from "./team-takeover.ts";
import { proveManagedVault } from "./team-vault-runtime.ts";

await Effect.runPromise(
  Effect.gen(function* run() {
    const sql = yield* SqlClient.SqlClient;
    assert.deepEqual(
      yield* sql`SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename LIKE 'gateway_%'`,
      []
    );
    switch (process.argv[2]) {
      case "--renewal-refused": {
        yield* takeover(false);
        console.log(
          "PASS upstream and client close before expiry, then takeover and swap"
        );
        return;
      }
      case "--frozen": {
        yield* takeover(true);
        console.log(
          "PASS frozen owner drops buffered output after takeover and swap"
        );
        return;
      }
      case undefined: {
        yield* proveManagedVault;
        console.log(
          "PASS vault admission, short lease refusal, in-flight swap and planned drain"
        );
        return;
      }
      default: {
        assert.fail("unknown vault case");
      }
    }
  }).pipe(Effect.provide(proxyDatabase), Effect.timeout(30_000))
);
