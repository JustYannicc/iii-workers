import type { boundAccessClient } from "access/client";
import { Effect } from "effect";

import { refusal } from "../routing/types.ts";
import type { RoutingError } from "../routing/types.ts";
import { refused } from "./managed-http.ts";
import { verificationFailure } from "./verification.ts";

export type AdminAccess = Pick<
  ReturnType<typeof boundAccessClient>,
  "verifySession"
>;

export const verifyAdmin = (
  access: AdminAccess,
  session: string,
  signal: AbortSignal
) =>
  Effect.tryPromise({
    try: async (active) =>
      await access.verifySession(session, AbortSignal.any([signal, active])),
    catch: (error) => refusal(verificationFailure(error).reason),
  }).pipe(
    Effect.flatMap(
      ({
        caller,
        credential,
        team,
        admin,
        expiresAt,
        maxConcurrent,
        entitlements,
      }) => {
        if (signal.aborted) {
          return Effect.fail(refusal("unavailable"));
        }
        if (!admin || !(expiresAt > Date.now())) {
          return Effect.fail(refusal("forbidden"));
        }
        return Effect.succeed({
          caller,
          credential,
          team,
          admin,
          expiresAt,
          maxConcurrent,
          entitlements,
        });
      }
    )
  );

export const adminFailure = (error: RoutingError) => {
  if (error.reason === "denied") {
    return refused(401, "access_denied");
  }
  if (error.reason === "forbidden") {
    return refused(403, "access_denied");
  }
  if (error.reason === "rate_limited") {
    return refused(429, "rate_limited", error.retryAfterSeconds);
  }
  return refused(503, "managed_unavailable", error.retryAfterSeconds);
};
