// Whether the name a send or a snooze was made under is still the same Google account. A person may
// remove an account and sign another in under its name before what was planned is due, and a mail
// must never go out as somebody else, nor another mailbox be changed.
import { ServiceUnavailable, UnknownService } from "connect/contracts";
import { Effect, Schema } from "effect";
import { isSameAccount } from "iii-effect-adapters/owner";
import type { Owner } from "iii-effect-adapters/owner";

import { service } from "./service.ts";

/** The account of this name is not the one it was planned for: nothing was asked of Gmail. */
export class AccountChanged extends Schema.TaggedError<AccountChanged>()(
  "AccountChanged",
  { account: Schema.String }
) {
  override get message() {
    return `${this.account} is another Google account now than when this was planned, so nothing was done.`;
  }
}

/**
 * Fails unless the name still means the owner; a row from before owners were kept is not checked.
 * connect not knowing Gmail yet, as right after it restarted, is a defect of its kit: here it is an
 * answer still to come, to be asked for again. Any other defect stays one.
 */
export const stillOwned = (owner: Owner | undefined, account: string) =>
  owner === undefined
    ? Effect.void
    : service.find(account).pipe(
        Effect.catchDefect((defect) =>
          defect instanceof UnknownService
            ? Effect.fail(
                new ServiceUnavailable({
                  reason: "connect does not know Gmail yet",
                  service: "gmail",
                })
              )
            : Effect.die(defect)
        ),
        Effect.filterOrFail(
          (found) => isSameAccount(owner, found),
          () => new AccountChanged({ account })
        ),
        Effect.asVoid
      );
