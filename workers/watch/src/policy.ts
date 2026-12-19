import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { aliases, invalidHistory } from "./aliases.ts";
import { Policy } from "./policy-config.ts";

export { Policy } from "./policy-config.ts";
export type PolicyValues = typeof Policy.Type;

// Readers use the same policy snapshot as the worker, including on a
// replacement task that has not read its local configuration yet.
export const initializePolicy = Effect.gen(function* createPolicyTable() {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS watch_policy (id INTEGER PRIMARY KEY, policy TEXT NOT NULL)`;
});
export const encodePolicy = (policy: PolicyValues, basis = "current") =>
  Effect.gen(function* protectPolicy() {
    const names = yield* aliases;
    const json = yield* Schema.encodeEffect(Schema.fromJsonString(Policy))({
      ...policy,
      prices: policy.prices.map((p) =>
        p.equivalentAccount === undefined
          ? p
          : {
              ...p,
              equivalentAccount: names.account(p.provider, p.equivalentAccount),
            }
      ),
    });
    return JSON.stringify({ json, proof: names.policy(basis, json) });
  });

const envelope = Schema.fromJsonString(
  Schema.Struct({ json: Schema.String, proof: Schema.String })
);
export const decodePolicy = (text: string | undefined, basis = "current") =>
  Effect.gen(function* verifyPolicy() {
    const names = yield* aliases;
    const { json, proof } = yield* Schema.decodeUnknownEffect(envelope)(text);
    if (names.policy(basis, json) !== proof) {
      return yield* invalidHistory();
    }
    return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Policy))(
      json
    );
  });

export const savePolicy = (policy: PolicyValues) =>
  Effect.gen(function* replacePolicy() {
    const sql = yield* SqlClient.SqlClient;
    const json = yield* encodePolicy(policy);
    yield* sql`INSERT INTO watch_policy(id,policy) VALUES(1,${json})
    ON CONFLICT(id) DO UPDATE SET policy=excluded.policy WHERE watch_policy.policy<>excluded.policy`;
  });
export const readPolicy = Effect.gen(function* policySnapshot() {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{
    readonly policy: string;
  }>`SELECT policy FROM watch_policy WHERE id=1`;
  return yield* decodePolicy(row?.policy);
});
