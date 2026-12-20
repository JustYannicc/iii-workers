import { Schema } from "effect";
import { errors } from "jose";

import { DeniedError, requireValue } from "./error.ts";
import { secret } from "./keys.ts";
import { Token, endpoint, idTokens, post } from "./oidc.ts";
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
export const devices = (policy: Policy) => {
  const device = endpoint(policy.deviceEndpoint);
  const token = endpoint(policy.tokenEndpoint);
  const verifyIdToken = idTokens(policy);
  const verification = endpoint(policy.verificationOrigin).origin;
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
    const subject = await verifyIdToken(
      grant.idToken,
      grant.nonce,
      grant.expires
    );
    return { subject, revision: grant.revision };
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
