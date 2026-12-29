// Whether the name a send or a snooze was made under is still the same Google account. A person may
// remove an account and sign another in under its name before what was planned is due, and a mail
// must never go out as somebody else, nor another mailbox be changed.
import { UnknownService } from "connect/contracts";
import { notAsked } from "connect/service";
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
 * connect not knowing Gmail yet, as right after it restarted, is a defect of its kit. For one question of
 * connect's, or one request, it is an answer still to come: connect never took it, so nothing was sent and
 * it can be asked again. Any other defect stays one.
 */
export const onceKnown = <A, E, R>(ask: Effect.Effect<A, E, R>) =>
  ask.pipe(
    Effect.catchDefect((defect) =>
      defect instanceof UnknownService
        ? Effect.fail(notAsked("gmail"))
        : Effect.die(defect)
    )
  );

/** Fails unless the name still means the owner; a row from before owners were kept is not checked. */
export const stillOwned = (owner: Owner | undefined, account: string) =>
  owner === undefined
    ? Effect.void
    : service.find(account).pipe(
        onceKnown,
        Effect.filterOrFail(
          (found) => isSameAccount(owner, found),
          () => new AccountChanged({ account })
        ),
        Effect.asVoid
      );

/**
 * Asks something of the owner's mailbox, and takes its answer only when the name was the owner's
 * before and is nobody else's after: what another mailbox answers, a success included, says nothing
 * about what was planned in this one. A name that is gone by then was still the owner's when Gmail
 * was asked.
 */
export const askedOfOwner =
  (owner: Owner | undefined, account: string) =>
  <A, E, R>(ask: Effect.Effect<A, E, R>) =>
    stillOwned(owner, account).pipe(
      Effect.andThen(Effect.result(ask)),
      Effect.tap(() =>
        stillOwned(owner, account).pipe(
          Effect.catchTag("AccountNotFound", () => Effect.void)
        )
      ),
      Effect.flatMap(Effect.fromResult)
    );
