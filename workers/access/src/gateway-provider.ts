import { createHmac, randomBytes } from "node:crypto";

import { Effect, Redacted } from "effect";
import { lookup } from "iii-effect-adapters/generation";
import type { Generation } from "iii-effect-adapters/generation";
import { privateSql } from "iii-effect-adapters/private-sql";

import {
  boundAccessClient,
  isAccessDenied,
  isAccessForbidden,
  isAccessRateLimited,
} from "./client.ts";

interface Credential {
  readonly value: Redacted.Redacted;
}

const unavailable = { _tag: "Unavailable" } as const;
// A provider belongs to one writer generation. Replacing it also invalidates
// outstanding checks, even if the new directory has the same local IDs.
export const accessProvider = (port: number, token: Generation) => {
  const client = boundAccessClient(port, token);
  const instance = randomBytes(32);
  return {
    verdict: (credential: Credential, signal: AbortSignal) =>
      Effect.tryPromise({
        try: async (interrupted) => {
          const stop = AbortSignal.any([signal, interrupted]);
          if (stop.aborted) {
            return unavailable;
          }
          const principal = await client.verify(
            Redacted.value(credential.value),
            stop
          );
          if (stop.aborted || principal.expiresAt <= Date.now()) {
            return unavailable;
          }
          return {
            _tag: "Team",
            team: principal.team,
            binding: Redacted.make(
              createHmac("sha256", instance)
                .update(
                  JSON.stringify([principal.caller, principal.credential])
                )
                .digest("base64url")
            ),
          } as const;
        },
        catch: (error) => {
          if (isAccessDenied(error) || isAccessForbidden(error)) {
            return { _tag: "Denied" } as const;
          }
          if (isAccessRateLimited(error)) {
            // Static keys share a one-minute counter per owner.
            return { _tag: "RateLimited", retryAfterSeconds: 60 } as const;
          }
          return unavailable;
        },
      }).pipe(Effect.catch(Effect.succeed)),
  };
};

// A failed lookup fails construction. The caller must keep refusing requests
// until it can establish a provider for the active writer.
export const accessProviderForOwner = (
  port: number,
  pool: string,
  owner: string
) =>
  lookup(pool, owner).pipe(
    privateSql,
    Effect.map((token) => accessProvider(port, token))
  );
