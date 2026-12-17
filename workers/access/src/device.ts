import { Schema } from "effect";
import { createRemoteJWKSet, jwtVerify, customFetch, errors } from "jose";

import { DeniedError, requireValue } from "./error.ts";
import { secret } from "./keys.ts";
import type { Policy } from "./trust.ts";

interface Pending {
  code: string;
  idToken?: string;
  nonce: string;
  interval: number;
  next: number;
  expires: number;
  revision: number;
}
const Seconds = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: 3600 })
);
const Grant = Schema.Struct({
  device_code: Schema.NonEmptyString,
  user_code: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9 -]{3,64}$/u)),
  verification_uri: Schema.NonEmptyString.check(Schema.isMaxLength(2048)),
  expires_in: Seconds,
  interval: Schema.optionalKey(Seconds),
});
const Token = Schema.Struct({ id_token: Schema.NonEmptyString });
const OAuthError = Schema.Struct({
  error: Schema.Literals([
    "authorization_pending",
    "slow_down",
    "expired_token",
    "access_denied",
  ]),
});

const endpoint = (value: string) => {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.hash || url.username || url.password) {
    throw new DeniedError(503);
  }
  return url;
};
const post = async (url: URL, fields: Record<string, string>) => {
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

export const devices = (policy: Policy) => {
  const device = endpoint(policy.deviceEndpoint);
  const token = endpoint(policy.tokenEndpoint);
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
  const verification = endpoint(policy.verificationOrigin).origin;
  endpoint(policy.issuer);
  const pending = new Map<string, Pending>();

  const start = async (revision: number) => {
    const now = Date.now();
    for (const [id, grant] of pending) {
      if (grant.expires <= now) {
        pending.delete(id);
      }
    }
    if (pending.size >= 512) {
      throw new DeniedError(429);
    }
    const nonce = secret();
    const grant = await post(device, {
      client_id: policy.clientId,
      scope: "openid",
      nonce,
      acr_values: policy.acr,
      max_age: "300",
    });
    if (
      !Schema.is(Grant)(grant) ||
      endpoint(grant.verification_uri).origin !== verification ||
      new URL(grant.verification_uri).search !== ""
    ) {
      throw new DeniedError(502);
    }
    const deviceCode = secret();
    const interval = grant.interval ?? 5;
    pending.set(deviceCode, {
      code: grant.device_code,
      nonce,
      revision,
      next: now + interval * 1000,
      interval,
      expires: now + grant.expires_in * 1000,
    });
    return {
      deviceCode,
      userCode: grant.user_code,
      verificationUri: grant.verification_uri,
      expiresIn: grant.expires_in,
      interval,
    };
  };

  const redeem = async (grant: Pending) => {
    const result = await post(token, {
      client_id: policy.clientId,
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      device_code: grant.code,
    });
    if (!Schema.is(Token)(result)) {
      throw new DeniedError(400);
    }
    return result.id_token;
  };

  const exchange = async (grant: Pending) => {
    // A device grant can be redeemed once. On a temporary key service outage,
    // retry verification of that same token without a second redemption.
    grant.idToken ??= await redeem(grant);
    const { payload } = await jwtVerify(grant.idToken, keys, {
      algorithms: ["RS256", "ES256"],
      issuer: policy.issuer,
      audience: policy.clientId,
      requiredClaims: ["sub", "exp", "iat", "nonce", "acr", "auth_time"],
      maxTokenAge: 300,
    });
    if (
      !Schema.is(Schema.NonEmptyString)(payload.sub) ||
      payload.nonce !== grant.nonce ||
      payload.acr !== policy.acr ||
      !Schema.is(Schema.Int)(payload.auth_time) ||
      payload.auth_time * 1000 > Date.now() ||
      payload.auth_time * 1000 < Date.now() - 300_000 ||
      (payload.azp !== undefined && payload.azp !== policy.clientId) ||
      (Array.isArray(payload.aud) && payload.aud.length !== 1) ||
      Date.now() >= grant.expires
    ) {
      throw new DeniedError(400);
    }
    return { subject: payload.sub, revision: grant.revision };
  };

  const poll = async (handle: string) => {
    const grant = requireValue(pending.get(handle), 400, "expired_token");
    pending.delete(handle);
    if (Date.now() >= grant.expires) {
      throw new DeniedError(400, "expired_token");
    }
    try {
      if (Date.now() < grant.next) {
        throw new DeniedError(400, "slow_down");
      }
      return await exchange(grant);
    } catch (error_) {
      const error =
        error_ instanceof errors.JWKSTimeout
          ? new DeniedError(400, "slow_down")
          : error_;
      if (
        error instanceof DeniedError &&
        (error.code === "authorization_pending" || error.code === "slow_down")
      ) {
        if (error.code === "slow_down") {
          grant.interval += 5;
        }
        grant.next = Date.now() + grant.interval * 1000;
        if (grant.idToken !== undefined) {
          grant.expires = Math.min(grant.expires, Date.now() + 300_000);
        }
        pending.set(handle, grant);
        throw error;
      }
      throw new DeniedError(
        400,
        error instanceof DeniedError && error.code === "expired_token"
          ? "expired_token"
          : "access_denied"
      );
    }
  };
  return { start, poll };
};
