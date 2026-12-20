import { createHash } from "node:crypto";

import { Schema } from "effect";

import { DeniedError, requireValue } from "./error.ts";
import { secret } from "./keys.ts";
import { Token, endpoint, idTokens, post } from "./oidc.ts";
import type { Policy } from "./trust.ts";

// Administrator sign-in is an authorization code flow with PKCE and a loopback
// redirect (RFC 8252). The verifier never leaves the machine that started the
// sign-in until it redeems the code, so an approval cannot be redeemed
// anywhere else. A device sign-in never grants administrator rights.
interface Pending {
  nonce: string;
  redirect: string;
  challenge: string;
  expires: number;
  revision: number;
}
const lifetime = 600_000;
const limit = 512;
const loopback = /^http:\/\/127\.0\.0\.1:(?<port>[0-9]{4,5})\/callback$/u;
const base64url = /^[A-Za-z0-9_-]{43}$/u;
const verifierFormat = /^[A-Za-z0-9._~-]{43,128}$/u;
export const AdminStart = Schema.Struct({
  redirectUri: Schema.String,
  codeChallenge: Schema.String,
});
export const AdminComplete = Schema.Struct({
  state: Schema.String,
  code: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(2048)),
  codeVerifier: Schema.String,
});

const challengeOf = (verifier: string) =>
  createHash("sha256").update(verifier).digest("base64url");

const validRedirect = (value: string) => {
  const port = Number(loopback.exec(value)?.groups?.port);
  return Number.isInteger(port) && port >= 1024 && port <= 65_535;
};

const notConfigured = (): never => {
  throw new DeniedError(404);
};

export const adminSignIn = (policy: Policy) => {
  if (policy.authorizationEndpoint === undefined) {
    // No administrator sign-in configured: administrator routes refuse.
    return { start: notConfigured, complete: notConfigured };
  }
  const authorize = endpoint(policy.authorizationEndpoint);
  const token = endpoint(policy.tokenEndpoint);
  const verifyIdToken = idTokens(policy);
  const pending = new Map<string, Pending>();

  const start = (input: typeof AdminStart.Type, revision: number) => {
    if (
      !validRedirect(input.redirectUri) ||
      !base64url.test(input.codeChallenge)
    ) {
      throw new DeniedError(400, "invalid_request");
    }
    const now = Date.now();
    for (const [state, entry] of pending) {
      if (entry.expires <= now) {
        pending.delete(state);
      }
    }
    if (pending.size >= limit) {
      throw new DeniedError(429, "rate_limited");
    }
    const state = secret();
    const nonce = secret();
    pending.set(state, {
      nonce,
      redirect: input.redirectUri,
      challenge: input.codeChallenge,
      expires: now + lifetime,
      revision,
    });
    const url = new URL(authorize);
    url.search = new URLSearchParams({
      response_type: "code",
      client_id: policy.clientId,
      redirect_uri: input.redirectUri,
      scope: "openid",
      state,
      nonce,
      code_challenge: input.codeChallenge,
      code_challenge_method: "S256",
      acr_values: policy.acr,
      max_age: "300",
    }).toString();
    return { url: url.toString(), expiresIn: lifetime / 1000 };
  };

  const complete = async (input: typeof AdminComplete.Type) => {
    const { state, code, codeVerifier } = input;
    if (!base64url.test(state)) {
      throw new DeniedError(400, "invalid_request");
    }
    // Single use: a state is gone after its first redemption attempt.
    const entry = requireValue(pending.get(state), 400, "expired_token");
    pending.delete(state);
    if (Date.now() >= entry.expires) {
      throw new DeniedError(400, "expired_token");
    }
    // Check the verifier before contacting the issuer.
    if (
      !verifierFormat.test(codeVerifier) ||
      challengeOf(codeVerifier) !== entry.challenge
    ) {
      throw new DeniedError(400, "access_denied");
    }
    let result: unknown;
    try {
      result = await post(token, {
        grant_type: "authorization_code",
        client_id: policy.clientId,
        code,
        redirect_uri: entry.redirect,
        code_verifier: codeVerifier,
      });
    } catch (error) {
      // The code may already be spent. Start again rather than retrying.
      throw error instanceof DeniedError && error.code === "slow_down"
        ? new DeniedError(503, "unavailable")
        : new DeniedError(400, "access_denied");
    }
    if (!Schema.is(Token)(result)) {
      throw new DeniedError(400, "access_denied");
    }
    try {
      const subject = await verifyIdToken(
        result.id_token,
        entry.nonce,
        entry.expires
      );
      return { subject, revision: entry.revision };
    } catch {
      throw new DeniedError(400, "access_denied");
    }
  };
  return { start, complete };
};
