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
  /** For an Amazon device sign-in: the device's ADP token, which signs requests. Never answered. */
  adp_token: Schema.optionalKey(Schema.String),
  /** For an Amazon device sign-in: the device's private key. Never answered. */
  device_private_key: Schema.optionalKey(Schema.String),
  /** For an Amazon device sign-in: the device registered, as connect::accounts::device answers it. */
  device: Schema.optionalKey(
    Schema.Struct({
      customer_id: Schema.String,
      serial: Schema.String,
      type: Schema.String,
    })
  ),
});
export type Grant = typeof Grant.Type;

/**
 * What a grant carries besides its tokens, kept through every renewal: an Identity Center
 * sign-in's client, or an Amazon device's keys and facts.
 */
export type GrantExtras = Pick<
  Grant,
  | "client_secret"
  | "client_expires_at"
  | "adp_token"
  | "device_private_key"
  | "device"
>;

/** A grant's extras, to keep them through a renewal. */
export const extrasOf = (grant: Grant): GrantExtras => {
  const extras: { -readonly [K in keyof GrantExtras]: GrantExtras[K] } = {};
  if (grant.client_secret !== undefined) {
    extras.client_secret = grant.client_secret;
    if (grant.client_expires_at !== undefined) {
      extras.client_expires_at = grant.client_expires_at;
    }
  }
  if (grant.adp_token !== undefined) {
    extras.adp_token = grant.adp_token;
  }
  if (grant.device_private_key !== undefined) {
    extras.device_private_key = grant.device_private_key;
  }
  if (grant.device !== undefined) {
    extras.device = grant.device;
  }
  return extras;
};
const GrantJson = Schema.fromJsonString(Grant);
export const decodeGrant = Schema.decodeUnknownOption(GrantJson);
export const encodeGrant = Schema.encodeSync(GrantJson);

/**
 * The grant a token response amounts to. A response without a refresh token keeps the one we
 * have, unless the service rotates them: then the one we have is spent, and using it again an
 * hour later would look like theft and get every token of the app revoked.
 */
/**
 * The granted scopes connect keeps: only those it asked for. An answer that says more was granted
 * says it in the service's words, which connect does not keep.
 */
export const askedOnly = (
  granted: readonly string[],
  asked: readonly string[]
): string[] => [...new Set(granted.filter((scope) => asked.includes(scope)))];

export const grantOf = (
  tokens: Tokens,
  clientId: string,
  at: number,
  /**
   * The scopes the sign-in asked for: the granted scopes kept are cut down to them, whatever the
   * answer (or the grant it renews) says was granted.
   */
  asked: readonly string[],
  previous?: {
    readonly refreshToken: string | undefined;
    readonly rotates: boolean;
    readonly scopes?: readonly string[] | undefined;
  }
): Grant => {
  const said = Option.getOrUndefined(tokens.scopes) ?? previous?.scopes;
  const scopes = said === undefined ? undefined : askedOnly(said, asked);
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
