import { Schema } from "effect";

import { EntitlementSchema, ScopeName, Team } from "./client.ts";

// Trust roots belong to the deployment. A change through an ordinary settings call must
// never be able to appoint an issuer, redirect a credential or grant an administrator.
const positive = Schema.Int.check(Schema.isGreaterThan(0));
export const PolicySchema = Schema.Struct({
  issuer: Schema.NonEmptyString,
  clientId: Schema.NonEmptyString,
  deviceEndpoint: Schema.NonEmptyString,
  tokenEndpoint: Schema.NonEmptyString,
  // Administrator sign-in. Without it no session is ever an administrator.
  authorizationEndpoint: Schema.optionalKey(Schema.NonEmptyString),
  jwksUri: Schema.NonEmptyString,
  verificationOrigin: Schema.NonEmptyString,
  acr: Schema.NonEmptyString,
  teams: Schema.Array(Schema.Struct({ group: ScopeName, team: Team })),
  admins: Schema.Array(ScopeName),
  toolsOnly: Schema.Array(ScopeName),
  entitlements: Schema.Array(EntitlementSchema),
  maxConcurrent: positive,
  staticPerMinute: positive,
});
export type Policy = typeof PolicySchema.Type;
export const SettingsSchema = Schema.Struct({
  policy: PolicySchema,
  databaseUrl: Schema.NonEmptyString,
  scimDigest: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
});
export type Settings = typeof SettingsSchema.Type;
