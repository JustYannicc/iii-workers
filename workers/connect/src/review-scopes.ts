// The Allow page shows what the token permits. Only the private grant holds extra scopes.
import { Effect, Option, Redacted } from "effect";

import { suiteOf } from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import type { Service } from "./contracts.ts";
import { Credentials } from "./credentials.ts";
import { acceptedEntries } from "./declared-entries.ts";
import { fingerprintOf } from "./delivery-secrets.ts";
import { unavailable } from "./failures.ts";
import { scopeSet } from "./grant.ts";
import { say } from "./said.ts";
import { atSite } from "./sites.ts";

/** Keep the actual scope answer in the secret grant, separate from requested account scopes. */
export const reviewExtras = Effect.fnUntraced(function* reviewExtras(
  suite: string,
  scopes: Option.Option<readonly string[]>,
  requestedAtSignIn?: readonly string[]
) {
  // Only a sign-in we started has a known request. An import brings another grant.
  const granted = Option.getOrElse(scopes, () => requestedAtSignIn);
  if (granted === undefined) {
    return {};
  }
  const entries = yield* acceptedEntries();
  return entries.some(
    ({ entry, handover }) =>
      handover?.onAllow === true && suiteOf(entry.description) === suite
  )
    ? { review_scopes: granted }
    : {};
});

export const scopesForReview = Effect.fnUntraced(function* scopesForReview(
  service: Service,
  record: AccountRecord
) {
  return service.auth.type === "oauth2"
    ? yield* (yield* Credentials).reviewScopes(record)
    : Option.some(record.scopes);
});

/** OAuth tokens renew under one grant. A replacement key needs its own decision. */
export const reviewStamp = Effect.fnUntraced(function* reviewStamp(
  service: Service,
  record: AccountRecord,
  scopes: readonly string[],
  supplied?: Redacted.Redacted
) {
  const failed = () => unavailable(service.id, say("credentials.store-silent"));
  const parts = ["connect.review", JSON.stringify(scopeSet(scopes))];
  if (service.auth.type === "api_key") {
    // Review the same credential delivery uses, including the user for Basic auth.
    // A trial reads the key without changing the account. Store failures still propagate.
    const key =
      supplied ??
      (yield* (yield* Credentials)
        .trial(atSite(service, record.site), record)
        .pipe(Effect.catchTag("SignInRequired", () => Effect.void)));
    if (key === undefined) {
      return;
    }
    parts.push(
      record.key_revision ?? "",
      yield* fingerprintOf(key).pipe(Effect.mapError(failed))
    );
  }
  return yield* fingerprintOf(Redacted.make(JSON.stringify(parts))).pipe(
    Effect.mapError(failed)
  );
});
