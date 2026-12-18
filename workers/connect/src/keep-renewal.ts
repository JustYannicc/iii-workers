// The last write of a sign-in that keeps an account (OAuth, a PIN, Amazon's device sign-in,
// AWS's). A renewal's record goes in only while the account is still the one the renewal was
// checked against, and a renewal that lost keeps nothing of itself.
import { Effect, Option } from "effect";

import {
  needsSignIn,
  saveAccount,
  saveRenewal,
  storedAccount,
} from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import type { Service, ServiceUnavailable, SignInFailed } from "./contracts.ts";
import { signInFailed } from "./failures.ts";
import { say, suiteNameOf } from "./said.ts";

/** What a sign-in's last write needs to know of the sign-in. */
export interface Finishing {
  /** Whether it signs `existing` in again. */
  readonly renew: boolean;
  /** The account as the sign-in checked it, read before its sign-in was stored. */
  readonly existing: AccountRecord | undefined;
  readonly service: Service;
  /** Forgets the sign-in it just stored. */
  readonly forget: Effect.Effect<void, ServiceUnavailable>;
  /** How its failure is kinded where it fails because the account changed. */
  readonly lostAs: SignInFailed["kind"];
}

/**
 * Save a renewal's record (saveRenewal), or, when the account was removed, made again or narrowed
 * while it went on, keep nothing: the sign-in it just stored is forgotten, and an account still
 * under the name says it needs a sign-in, since what it had stored was replaced. Whether it was
 * saved.
 */
const keepRenewal = Effect.fnUntraced(function* keepRenewal(
  finishing: Finishing,
  record: AccountRecord,
  checked: AccountRecord
) {
  if (yield* saveRenewal(record, checked)) {
    return true;
  }
  yield* Effect.logWarning(
    "a renewal lost to a change of its account meanwhile: nothing of it is kept"
  );
  yield* finishing.forget.pipe(
    Effect.catchTag("ServiceUnavailable", ({ reason }) =>
      Effect.logWarning(`its saved sign-in was not forgotten: ${reason}`)
    )
  );
  const now = yield* storedAccount(record);
  if (Option.isSome(now)) {
    yield* needsSignIn(
      now.value,
      finishing.service.name,
      say("sign-in.renewal-lost", { suite: suiteNameOf(finishing.service) })
    );
  }
  return false;
});

/**
 * Write a finished sign-in's record: a sign-in that may make or widen the account as it is
 * (saveAccount), a renewal only while the account is still the one it was checked against, failing
 * with `sign-in.renewal-lost` when it is not.
 */
export const keepSignIn = Effect.fnUntraced(function* keepSignIn(
  finishing: Finishing,
  record: AccountRecord
) {
  if (!finishing.renew) {
    return yield* saveAccount(record);
  }
  const { existing } = finishing;
  if (
    existing === undefined ||
    !(yield* keepRenewal(finishing, record, existing))
  ) {
    return yield* signInFailed(
      finishing.lostAs,
      say("sign-in.renewal-lost", { suite: suiteNameOf(finishing.service) })
    );
  }
});
