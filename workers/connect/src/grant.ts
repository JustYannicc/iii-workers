/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// A sign-in as it is stored: what a token response amounts to, and its one JSON form.
import { Option, Redacted, Schema } from "effect";

import type { Tokens } from "./oauth.ts";

/** A grant is a set. Compare it privately before deciding whether to save a renewal. */
export const scopeSet = (scopes: readonly string[]) =>
  [...new Set(scopes)].toSorted();

/** Everything a sign-in asks for a service: what it needs, then what it can do without. */
export const askedScopes = (auth: {
  readonly scopes: readonly string[];
  readonly more_scopes?: readonly string[];
}): readonly string[] => [...auth.scopes, ...(auth.more_scopes ?? [])];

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
  /** Milliseconds since the epoch: when the refresh token stops, where the service said so. */
  refresh_ends_at: Schema.optionalKey(Schema.Finite),
  /** What the sign-in covers: with it, a lost account record knows which services were on. */
  scopes: Schema.optionalKey(Schema.Array(Schema.String)),
  /** For a declared Allow page only. Never used to turn on services or shown on the account. */
  review_scopes: Schema.optionalKey(Schema.Array(Schema.String)),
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
  /**
   * The account the sign-in that wrote it was for (its account_id): the grant is that account's
   * alone. Absent on a grant from before connect kept it.
   */
  account_id: Schema.optionalKey(Schema.String),
  /** The write that made it, so connect takes back exactly what it wrote and nothing after it. */
  generation: Schema.optionalKey(Schema.String),
  /** Milliseconds since the epoch its sign-in wrote it. */
  written_at: Schema.optionalKey(Schema.Finite),
  /**
   * Written by a sign-in whose account was not saved yet, or was refused: never enough to make an
   * account or connect one again. Its sign-in, or connect's sweep, takes the mark off once the
   * account is saved, or takes the grant back.
   */
  pending: Schema.optionalKey(Schema.Literal(true)),
});
export type Grant = typeof Grant.Type;

/**
 * What a grant carries besides its tokens, kept through every renewal: an Identity Center
 * sign-in's client, or an Amazon device's keys and facts.
 */
export type GrantExtras = Pick<
  Grant,
  | "review_scopes"
  | "client_secret"
  | "client_expires_at"
  | "adp_token"
  | "device_private_key"
  | "device"
  | "account_id"
  | "generation"
  | "written_at"
  | "pending"
>;

/** A grant's extras, to keep them through a renewal. */
export const extrasOf = (
  grant: Grant,
  reviewScopes = grant.review_scopes
): GrantExtras => {
  const extras: { -readonly [K in keyof GrantExtras]: GrantExtras[K] } = {};
  if (reviewScopes !== undefined) {
    extras.review_scopes = reviewScopes;
  }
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
  // Whose it is and which write made it stay through a renewal of its tokens: a refresh never
  // takes a pending mark off, nor hides which sign-in wrote it.
  if (grant.account_id !== undefined) {
    extras.account_id = grant.account_id;
  }
  if (grant.generation !== undefined) {
    extras.generation = grant.generation;
  }
  if (grant.written_at !== undefined) {
    extras.written_at = grant.written_at;
  }
  if (grant.pending === true) {
    extras.pending = true;
  }
  return extras;
};
const GrantJson = Schema.fromJsonString(Grant);
export const decodeGrant = Schema.decodeUnknownOption(GrantJson);
export const encodeGrant = Schema.encodeSync(GrantJson);

/**
 * What a grant taken back is replaced with: no grant (it decodes as none), and never deleted, since
 * the store deletes by name alone and a sign-in may have written that name since. The next sign-in
 * under the name writes over it.
 */
export const DISCARDED = JSON.stringify({ discarded: true });

/**
 * How long a sign-in has between storing its grant and saving its account: a grant pending for
 * longer is one a sign-in left behind (its record write or take-back failed), which connect's sweep
 * settles and another sign-in may write over.
 */
export const PENDING_SETTLES_AFTER_MS = 5 * 60_000;

/** Whether a grant is pending and older than a sign-in takes to finish. */
export const leftPending = (grant: Grant, at: number) =>
  grant.pending === true &&
  at - (grant.written_at ?? 0) >= PENDING_SETTLES_AFTER_MS;

/** Which sign-in wrote a grant, as its sign-in keeps it to accept or take it back. */
export interface Written {
  readonly service: string;
  readonly account: string;
  readonly generation: string;
}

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
    ...(tokens.refreshExpiresIn === undefined
      ? {}
      : { refresh_ends_at: at + tokens.refreshExpiresIn * 1000 }),
    ...(scopes === undefined ? {} : { scopes }),
  };
};

/** When the access token runs out and when the refresh token stops, as the account keeps them. */
export const expiry = (grant: Grant) => ({
  ...(grant.expires_at === undefined
    ? undefined
    : { expires_at: new Date(grant.expires_at).toISOString() }),
  ...(grant.refresh_ends_at === undefined
    ? undefined
    : { refresh_ends_at: new Date(grant.refresh_ends_at).toISOString() }),
});
