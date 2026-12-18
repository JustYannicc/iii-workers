import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { aliases, invalidHistory } from "./aliases.ts";

const cost = Schema.NullOr(
  Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0))
);
const rate = Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1 }));

export const Policy = Schema.Struct({
  annualLimit: cost,
  failureRate: rate,
  otherMonthlyUsd: cost,
  prices: Schema.Array(
    Schema.Struct({
      provider: Schema.String.check(
        Schema.isPattern(/^[A-Za-z0-9._-]{1,96}$/u)
      ),
      equivalentAccount: Schema.optionalKey(Schema.NonEmptyString),
      priceAsOf: Schema.NullOr(Schema.Int),
      monthlyUsdPerAccount: cost,
      fixedMonthlyUsd: cost,
    })
  ),
  reserve: rate.check(Schema.isLessThan(1)),
  weekStartsOn: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 6 })),
  zone: Schema.NonEmptyString,
});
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
