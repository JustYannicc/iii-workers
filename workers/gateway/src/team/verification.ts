import {
  isAccessDenied,
  isAccessForbidden,
  isAccessRateLimited,
} from "access/client";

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
