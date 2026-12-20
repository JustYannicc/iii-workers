import { Schema } from "effect";
import { createRemoteJWKSet, customFetch, jwtVerify } from "jose";

import { DeniedError } from "./error.ts";
import type { Policy } from "./trust.ts";

const OAuthError = Schema.Struct({
  error: Schema.Literals([
    "authorization_pending",
    "slow_down",
    "expired_token",
    "access_denied",
  ]),
});
export const Token = Schema.Struct({ id_token: Schema.NonEmptyString });

export const endpoint = (value: string) => {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.hash || url.username || url.password) {
    throw new DeniedError(503);
  }
  return url;
};

export const post = async (url: URL, fields: Record<string, string>) => {
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      body: new URLSearchParams(fields),
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(2000),
    });
  } catch {
    throw new DeniedError(400, "slow_down");
  }
  if (response.status >= 500 || response.status === 429) {
    throw new DeniedError(400, "slow_down");
  }
  const body: unknown = await response.json();
  if (response.status === 400 && Schema.is(OAuthError)(body)) {
    throw new DeniedError(400, body.error);
  }
  if (response.status !== 200) {
    throw new DeniedError(502);
  }
  return body;
};

// Verifies an ID token Access redeemed itself. Never one a client supplies.
export const idTokens = (policy: Policy) => {
  const keys = createRemoteJWKSet(endpoint(policy.jwksUri), {
    timeoutDuration: 2000,
    [customFetch]: async (url, options) => {
      let response: Response;
      try {
        response = await fetch(url, options);
      } catch {
        throw new DeniedError(400, "slow_down");
      }
      if (response.status === 429 || response.status >= 500) {
        throw new DeniedError(400, "slow_down");
      }
      return response;
    },
    cacheMaxAge: 60_000,
  });
  endpoint(policy.issuer);
  return async (idToken: string, nonce: string, expires: number) => {
    const { payload } = await jwtVerify(idToken, keys, {
      algorithms: ["RS256", "ES256"],
      issuer: policy.issuer,
      audience: policy.clientId,
      requiredClaims: ["sub", "exp", "iat", "nonce", "acr", "auth_time"],
      maxTokenAge: 300,
    });
    if (
      !Schema.is(Schema.NonEmptyString)(payload.sub) ||
      payload.nonce !== nonce ||
      payload.acr !== policy.acr ||
      !Schema.is(Schema.Int)(payload.auth_time) ||
      payload.auth_time * 1000 > Date.now() ||
      payload.auth_time * 1000 < Date.now() - 300_000 ||
      (payload.azp !== undefined && payload.azp !== policy.clientId) ||
      (Array.isArray(payload.aud) && payload.aud.length !== 1) ||
      Date.now() >= expires
    ) {
      throw new DeniedError(400);
    }
    return payload.sub;
  };
};
