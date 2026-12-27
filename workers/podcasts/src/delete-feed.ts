// Deleting a feed for good: for an agent on the person's approval, and by the button on the page.
import { Effect, Option } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import { dropAddress, heldSecret, keepNew, ownName } from "./addresses.ts";
import {
  deleteFeed,
  describeDeleteFeed,
  FeedsAlike,
  remove,
} from "./contracts.ts";
import { dropCopiesOf } from "./copy-store.ts";
import { deletion } from "./delete.contracts.ts";
import { NotThatFeed } from "./errors.ts";
import * as store from "./feed-store.ts";
import { said } from "./feeds-change.ts";
import { together } from "./tables.ts";
import { note } from "./take-up.ts";
import { readAlike } from "./told-apart.ts";

/** The feed to delete, when it is what the person read. */
const theOneRead = (
  id: string,
  read: { readonly isPrivate?: boolean; readonly title: string }
) =>
  Effect.gen(function* findingIt() {
    const row = yield* store.feedById(id);
    const isPrivate = row.private === 1;
    if (
      row.title !== read.title ||
      isPrivate !== (read.isPrivate ?? isPrivate)
    ) {
      return yield* new NotThatFeed({
        id,
        private: isPrivate,
        title: row.title,
      });
    }
    return row;
  });

/**
 * Keeps a feed's address again after its deletion failed: only the person has it besides. Kept first
 * and looked at afterwards, as in place.ts: when the feed is gone all the same, or read from another
 * place by now, whichever comes last leaves no address behind. A database that says nothing leaves it
 * kept, since one too many does less harm than one too few.
 */
const keepAgain = (id: string, address: string) =>
  Effect.gen(function* keepingAgain() {
    const name = ownName(id);
    yield* keepNew(name, address);
    const isWanted = yield* store.feedById(id).pipe(
      Effect.map(({ secret }) => secret === name),
      Effect.catchTags({
        NoSuchFeed: () => Effect.succeed(false),
        StoreUnavailable: () => Effect.succeed(true),
      })
    );
    if (!isWanted) {
      yield* dropAddress(name);
    }
  }).pipe(
    Effect.catch(() =>
      Effect.logError(`the address of ${id} may not be kept as it should be`)
    )
  );

const deleted = ({ id, secret }: store.FeedRow) =>
  Effect.gen(function* deleting() {
    const address =
      secret === ownName(id)
        ? yield* heldSecret(secret)
        : Option.none<string>();
    // The address first: a feed left without one says so, a secret left without a feed says nothing.
    yield* (secret === null ? Effect.void : dropAddress(secret)).pipe(
      Effect.andThen(
        together(Effect.andThen(dropCopiesOf(id), store.deleteFeed(id)))
      ),
      // Also when only the answer of the secrets worker was lost.
      Effect.onError(() =>
        Option.match(address, {
          onNone: () => Effect.void,
          onSome: (kept) => keepAgain(id, kept),
        })
      )
    );
    // Once more: a read or a move under way may have kept one before the feed was gone. Later ones
    // look for the feed themselves.
    yield* dropAddress(ownName(id)).pipe(
      Effect.tapError(() =>
        secret === null
          ? Effect.void
          : Effect.logWarning(`the address of ${id} was not looked for again`)
      ),
      Effect.ignore
    );
    return { id };
  });

/** The button on the page, which asked the person itself. */
export const removeLive = implement(remove, ({ id, title }) =>
  note({ feed: id }).pipe(
    Effect.andThen(theOneRead(id, { title })),
    Effect.flatMap(deleted)
  )
);

export const deleteFeedLive = implement(
  deleteFeed,
  ({ id, private_now, title_now }) =>
    Effect.gen(function* deleteHandler() {
      const log = yield* EvlogLogger;
      log.set({ podcasts: { feed: id } });
      yield* requirePersonApproval(deleteFeed);
      const row = yield* theOneRead(id, {
        isPrivate: private_now,
        title: title_now,
      });
      const twin = (yield* store.listFeeds(true)).find(
        (each) =>
          each.id !== id &&
          each.private === row.private &&
          readAlike(each.title, row.title, private_now)
      );
      if (twin !== undefined) {
        return yield* new FeedsAlike({ id, other_id: twin.id });
      }
      const gone = yield* deleted(row);
      yield* said("deleted");
      return gone;
    })
);

export const describeDeleteFeedLive = implementDescription(
  describeDeleteFeed,
  deletion.line
);
