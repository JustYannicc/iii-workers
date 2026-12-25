// What the three events' polls share: which accounts are looked at, and whose a cursor is.
import { createHash } from "node:crypto";

import { Effect, Schema } from "effect";
import { constUndefined } from "effect/Function";
import { EvlogLogger } from "iii-effect";
import { refusedPoll } from "iii-effect-adapters/changes";
import type {
  Change,
  Poll,
  PollFailed,
  RestartReason,
} from "iii-effect-adapters/changes";
import { ownerOf } from "removed-accounts";

import { service } from "./service.ts";
import { settings } from "./settings.ts";

/** The account a look is for. */
export interface Who {
  /** Its name on Connections. */
  readonly account: string;
  /** The person's id at that GitLab. */
  readonly user: string;
}

/** What a look found, and the place it goes on from. */
export interface Found<C, P> extends Pick<
  Poll<C>,
  "changes" | "more" | "said" | "unreadable"
> {
  readonly place: P;
}

/**
 * Whose a cursor is, as a hash: the person's id and which GitLab it is from, since two instances
 * both have a user 7. A name given to somebody else's account starts afresh.
 */
const whoseOf = (site: string | undefined, user: string) =>
  createHash("sha256")
    .update(`${site ?? ""}/${user}`)
    .digest("hex")
    .slice(0, 16);

/** A poll of changes() whose cursor holds a `place`; without one, `look` answers where now is. */
export const pollFrom = <P, C extends Change, R>(
  place: Schema.Codec<P, Schema.Json>,
  look: (
    who: Who,
    at: P | undefined
  ) => Effect.Effect<Found<C, P>, PollFailed, R>
) => {
  const Cursor = Schema.fromJsonString(
    Schema.Struct({ place, whose: Schema.String })
  );
  return (stored: string | undefined, account: string) =>
    Effect.gen(function* lookFromCursor() {
      const connected = yield* service
        .find(account)
        .pipe(Effect.mapError(refusedPoll));
      const { identity, site } = connected;
      const whose = whoseOf(site, identity.id);
      const at =
        stored === undefined
          ? undefined
          : yield* Schema.decodeEffect(Cursor)(stored).pipe(
              Effect.orElseSucceed(constUndefined)
            );
      let restarted: RestartReason | undefined;
      if (stored !== undefined && at?.whose !== whose) {
        restarted = at === undefined ? "token_dropped" : "account_changed";
      }
      const found = yield* look(
        { account, user: identity.id },
        restarted === undefined ? at?.place : undefined
      );
      (yield* EvlogLogger).set({
        gitlab: { account, changed: found.changes.length },
      });
      return {
        changes: found.changes,
        cursor: yield* Schema.encodeEffect(Cursor)({
          place: found.place,
          whose,
        }).pipe(Effect.orDie),
        more: found.more ?? false,
        owner: ownerOf(connected),
        restarted,
        said: found.said,
        unreadable: found.unreadable,
      } satisfies Poll<C>;
    });
};

// Every connected GitLab account, unless the person named some.
const watched = settings.get.pipe(
  Effect.flatMap(({ eventAccounts }) =>
    service.connected.pipe(
      Effect.map((accounts) =>
        eventAccounts.length === 0
          ? accounts
          : accounts.filter((account) => eventAccounts.includes(account))
      )
    )
  )
);

/** The options of changes() the settings give, the same for every event. */
export const shared = {
  attempts: settings.get.pipe(Effect.map(({ eventAttempts }) => eventAttempts)),
  dueLimit: settings.get.pipe(Effect.map(({ dueLimit }) => dueLimit)),
  every: settings.get.pipe(
    Effect.map(({ pollSeconds }) => `${pollSeconds} seconds` as const)
  ),
  keys: watched,
};
