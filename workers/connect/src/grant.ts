/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// A sign-in as it is stored: what a token response amounts to, and its one JSON form.
import { Option, Redacted, Schema } from "effect";

import type { Tokens } from "./oauth.ts";

/** What is stored per account, as one JSON value. */
export const Grant = Schema.Struct({
  access_token: Schema.String,
  /** The OAuth client the grant belongs to: with it, the stored value alone can be renewed. */
  client_id: Schema.optionalKey(Schema.String),
  /** For an Identity Center sign-in: the secret of the client connect registered for it. */
  client_secret: Schema.optionalKey(Schema.String),
  /** Milliseconds since the epoch: after it the client's secret is refused and the person signs in again. */
  client_expires_at: Schema.optionalKey(Schema.Finite),
  /** Milliseconds since the epoch; absent when the service gives no lifetime. */
  expires_at: Schema.optionalKey(Schema.Finite),
  refresh_token: Schema.optionalKey(Schema.String),
  /** What the sign-in covers: with it, a lost account record knows which services were on. */
  scopes: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type Grant = typeof Grant.Type;
const GrantJson = Schema.fromJsonString(Grant);
export const decodeGrant = Schema.decodeUnknownOption(GrantJson);
export const encodeGrant = Schema.encodeSync(GrantJson);

/**
 * The grant a token response amounts to. A response without a refresh token keeps the one we
 * have, unless the service rotates them: then the one we have is spent, and using it again an
 * hour later would look like theft and get every token of the app revoked.
 */
export const grantOf = (
  tokens: Tokens,
  clientId: string,
  at: number,
  previous?: {
    readonly refreshToken: string | undefined;
    readonly rotates: boolean;
    readonly scopes?: readonly string[] | undefined;
  }
): Grant => {
  const scopes = Option.getOrUndefined(tokens.scopes) ?? previous?.scopes;
  const refresh = Option.match(tokens.refreshToken, {
    onNone: () =>
      previous === undefined || previous.rotates
        ? undefined
        : previous.refreshToken,
    onSome: Redacted.value,
  });
  return {
    access_token: Redacted.value(tokens.accessToken),
    client_id: clientId,
    ...Option.match(tokens.expiresIn, {
      onNone: () => ({}),
      onSome: (seconds) => ({ expires_at: at + seconds * 1000 }),
    }),
    ...(refresh === undefined ? {} : { refresh_token: refresh }),
    ...(scopes === undefined ? {} : { scopes }),
  };
};

export const expiry = (grant: Grant) =>
  grant.expires_at === undefined
    ? {}
    : { expires_at: new Date(grant.expires_at).toISOString() };
