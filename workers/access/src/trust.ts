import { Schema } from "effect";

import { EntitlementSchema, ScopeName, Team } from "./client.ts";

const unusable = new Set([
  // The client listens here for a provider's own sign-in.
  1455, 54_545,
  // A browser refuses to open these (the Fetch standard's bad ports).
  1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666,
  6667, 6668, 6669, 6679, 6697, 10_080,
]);
const CallbackPort = Schema.Int.check(
  Schema.isBetween({ minimum: 1024, maximum: 65_535 }),
  Schema.makeFilter((port) => !unusable.has(port))
);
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
  // For an issuer that accepts only registered callback addresses. Without it
  // each administrator command chooses a free port.
  adminCallbackPort: Schema.optionalKey(CallbackPort),
  jwksUri: Schema.NonEmptyString,
  verificationOrigin: Schema.NonEmptyString,
  acr: Schema.NonEmptyString,
  teams: Schema.Array(Schema.Struct({ group: ScopeName, team: Team })),
  admins: Schema.Array(ScopeName),
  toolsOnly: Schema.Array(ScopeName),
  entitlements: Schema.Array(EntitlementSchema),
  maxConcurrent: positive,
  staticPerMinute: positive,
}).check(
  // A fixed port without a sign-in to use it is a mistake. Refuse it here: a
  // policy that reaches the store has already ended every session and key.
  Schema.makeFilter(
    ({ adminCallbackPort, authorizationEndpoint }) =>
      adminCallbackPort === undefined || authorizationEndpoint !== undefined
  )
);
export type Policy = typeof PolicySchema.Type;
export const SettingsSchema = Schema.Struct({
  policy: PolicySchema,
  databaseUrl: Schema.NonEmptyString,
  scimDigest: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
});
export type Settings = typeof SettingsSchema.Type;
