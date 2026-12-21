import {
  AccessVerificationError,
  isAccessDenied,
  isAccessForbidden,
  isAccessRateLimited,
} from "access/client";

import { RoutingError } from "../routing/types.ts";

export const verifierUnavailable = (cause: unknown) =>
  cause instanceof AccessVerificationError && cause.reason === "unavailable";

// Keep this refusal distinct from uncertain writes, which must not invite a retry.
export const unavailableVerifier = new RoutingError({
  reason: "unavailable",
  retryAfterSeconds: 1,
});

// A verifier outage must not tell a client to replace a working key.
export const verificationFailure = (cause: unknown) => {
  if (isAccessDenied(cause)) {
    return { status: 401, code: "unauthorized", reason: "denied" } as const;
  }
  if (isAccessForbidden(cause)) {
    return { status: 403, code: "forbidden", reason: "forbidden" } as const;
  }
  if (isAccessRateLimited(cause)) {
    return {
      status: 429,
      code: "rate_limited",
      reason: "rate_limited",
    } as const;
  }
  return { status: 503, code: "unavailable", reason: "unavailable" } as const;
};
