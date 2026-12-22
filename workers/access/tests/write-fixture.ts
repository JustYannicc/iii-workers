import assert from "node:assert/strict";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";

import { digest, login } from "../src/keys.ts";
import { store } from "../src/store.ts";
import type { Policy } from "../src/trust.ts";

export const policy: Policy = {
  issuer: "https://example.org",
  clientId: "client",
  authorizationEndpoint: "https://example.org/authorize",
  deviceEndpoint: "https://example.org/device",
  tokenEndpoint: "https://example.org/token",
  jwksUri: "https://example.org/keys",
  verificationOrigin: "https://example.org",
  acr: "test",
  teams: [{ group: "staff", team: "blue" }],
  admins: ["staff"],
  toolsOnly: [],
  entitlements: [],
  maxConcurrent: 1,
  staticPerMinute: 10,
};

export const prepared = Effect.gen(function* prepare() {
  const sql = yield* SqlClient.SqlClient;
  const directory = store(policy, Effect.void);
  yield* directory.initialize;
  const { session, admin } = yield* directory.transact((tx) => {
    tx.state.users.push({
      id: "abc",
      externalId: "one",
      active: true,
      userName: "one",
    });
    tx.state.groups.push({
      id: "def",
      externalId: "staff",
      displayName: "staff",
      members: ["abc"],
    });
    tx.state.revision += 1;
    return {
      session: login(tx, "one", tx.state.revision).session,
      admin: login(tx, "one", tx.state.revision, "admin").session,
    };
  });
  return { directory, session, admin, sql };
});

// Compare the document (including credentials and revision), counts and both
// audit tables without putting their contents in assertion failures.
export const snapshot = Effect.gen(function* snapshot() {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{
    document: string;
  }>`SELECT document FROM access_directory`;
  assert.ok(row);
  return {
    document: digest(row.document),
    counts: yield* sql`SELECT * FROM access_enrollment ORDER BY team, at_ms`,
    audit: yield* sql`SELECT action FROM access_audit ORDER BY sequence`,
    events:
      yield* sql`SELECT operation FROM events_admin_outbox ORDER BY occurred_at`,
  };
});

// Let PgClient finish the actual transaction, then fault only the return path.
export const afterTransaction = (
  sql: SqlClient.SqlClient,
  after: Effect.Effect<void>
) => {
  const withTransaction: typeof sql.withTransaction = (body) =>
    sql.withTransaction(body).pipe(Effect.tap(() => after));
  return Object.assign(sql.bind(undefined), sql, { withTransaction });
};
