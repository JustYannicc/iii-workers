// The Allow page shows what the token permits. Only the private grant holds extra scopes.
import { createHash } from "node:crypto";

import { Effect, Option } from "effect";

import { suiteOf } from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import type { Service } from "./contracts.ts";
import { Credentials } from "./credentials.ts";
import { acceptedEntries } from "./declared-entries.ts";

/** Keep the actual scope answer in the secret grant, separate from requested account scopes. */
export const reviewExtras = Effect.fnUntraced(function* reviewExtras(
  suite: string,
  scopes: Option.Option<readonly string[]>,
  fallback: readonly string[]
) {
  const entries = yield* acceptedEntries();
  return entries.some(
    ({ entry, handover }) =>
      handover?.onAllow === true && suiteOf(entry.description) === suite
  )
    ? { review_scopes: Option.getOrElse(scopes, () => fallback) }
    : {};
});

/** Bind the one-time question without keeping service-supplied text in state. */
export const scopeStamp = (scopes: readonly string[]) =>
  createHash("sha256").update(JSON.stringify(scopes.toSorted())).digest("hex");

export const scopesForReview = Effect.fnUntraced(function* scopesForReview(
  service: Service,
  record: AccountRecord
) {
  return service.auth.type === "oauth2"
    ? yield* (yield* Credentials)
        .reviewScopes(record)
        .pipe(
          Effect.catchTag("ServiceUnavailable", () =>
            Effect.succeed(Option.none<readonly string[]>())
          )
        )
    : Option.some(record.scopes);
});
