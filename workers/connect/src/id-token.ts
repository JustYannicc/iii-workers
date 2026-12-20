// OIDC Core 3.1.3.7. Only the direct HTTPS token response authenticates these claims.
// No header value selects an algorithm, key or address.
import { Buffer, isUtf8 } from "node:buffer";

import { Option, Predicate, Redacted, Schema } from "effect";

import { readAnswerJson } from "./answer-json.ts";
import type { OAuthService } from "./contracts.ts";
import { safeIdentity } from "./identity-filter.ts";
import type { Tokens } from "./oauth.ts";

const Fields = Schema.Record(Schema.String, Schema.Json);
const isFields = Schema.is(Fields);
const claimsOf = Schema.is(
  Schema.Struct({
    aud: Schema.Union([Schema.String, Schema.Array(Schema.String)]),
    azp: Schema.optionalKey(Schema.String),
    exp: Schema.Finite,
    iss: Schema.String,
  })
);

// Node's base64 decoder accepts both alphabets with or without padding. The signature
// is opaque, and no header field participates in deciding who signed in.
const COMPACT =
  /^(?<header>[\w+/-]+={0,2})\.(?<payload>[\w+/-]+={0,2})\.[^.]+$/u;

const payloadOf = (token: string) => {
  const { header, payload } = COMPACT.exec(token)?.groups ?? {};
  if (
    header === undefined ||
    payload === undefined ||
    Buffer.from(header, "base64").length === 0
  ) {
    return;
  }
  const bytes = Buffer.from(payload, "base64");
  if (!isUtf8(bytes)) {
    return;
  }
  const answer = readAnswerJson(bytes.toString("utf-8"));
  const claims: unknown = "json" in answer ? answer.json : undefined;
  return isFields(claims) && claimsOf(claims) ? claims : undefined;
};

const claim = (claims: typeof Fields.Type, key: string) => {
  const value = claims[key];
  return Object.hasOwn(claims, key) && Predicate.isString(value)
    ? value
    : undefined;
};

export const tokenIdentity = (
  identity: NonNullable<OAuthService["identity"]>,
  token: string,
  clientId: string,
  now: number,
  tokens: Tokens,
  previous?: Redacted.Redacted
) => {
  const claims = payloadOf(token);
  if (
    claims === undefined ||
    ![identity.issuer].flat().includes(claims.iss) ||
    ![claims.aud].flat().includes(clientId) ||
    (claims.azp !== undefined && claims.azp !== clientId) ||
    claims.exp <= now / 1000
  ) {
    return;
  }
  const id = claim(claims, identity.id);
  if (id === undefined || identity.name === undefined) {
    return;
  }
  return safeIdentity({ id, name: claim(claims, identity.name) ?? id }, [
    token,
    Redacted.value(tokens.accessToken),
    ...Option.toArray(tokens.refreshToken).map(Redacted.value),
    ...(previous === undefined ? [] : [Redacted.value(previous)]),
  ]);
};
