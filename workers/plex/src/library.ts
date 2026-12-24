import { UnexpectedAnswer } from "connect/service";
// Rating, playlists and collections on the person's server: one or two requests each, through
// connect.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import {
  addToCollection,
  createPlaylist,
  deletePlaylist,
  describeDeletePlaylist,
  describeRating,
  listCollectionItems,
  listCollections,
  naming,
  NotThatItem,
  NotThatPlaylist,
  playlistDeletion,
  rateItem,
  removeFromCollection,
  renamePlaylist,
} from "./library.contracts.ts";
import { container, Page, toItem } from "./plex.ts";
import type { Metadata } from "./plex.ts";
import { machineId, server, toServer } from "./server.ts";

const LIBRARY = "com.plexapp.plugins.library";
const who = (account: string | undefined) =>
  account === undefined ? {} : { account };
const note = (fields: Record<string, unknown>) =>
  Effect.gen(function* noting() {
    const log = yield* EvlogLogger;
    log.set({ plex: fields });
  });

/** How Plex names items of this server in a playlist or collection request. */
const itemsUri = (machine: string, ids: readonly string[]) =>
  `server://${machine}/${LIBRARY}/library/metadata/${ids.join(",")}`;

/** Which account a line names: the default one when none is given. */
const fromAccount = (account: string | undefined) =>
  account === undefined
    ? "from the default account"
    : `from the ${account} account`;

/** Whether the server's item is the one the person approved, by every part it was named with. */
const isApproved = (
  found: Metadata | undefined,
  named: typeof rateItem.input.Type
) => {
  if (found === undefined || found.title !== named.title) {
    return false;
  }
  if (found.type === "episode") {
    return (
      found.grandparentTitle === named.show &&
      found.parentIndex === named.season &&
      found.index === named.episode
    );
  }
  return found.year === named.year;
};

// A rating is shown to others in the person's name: nothing reaches Plex until the person has
// approved exactly this call, once, and the id is then checked to be the item they approved.
export const rateItemLive = implement(rateItem, (input) =>
  Effect.gen(function* rate() {
    const { account, id, rating } = input;
    const log = yield* EvlogLogger;
    log.set({ plex: { item: id, rating } });
    yield* requirePersonApproval(rateItem);
    const page = yield* toServer({
      ...who(account),
      method: "GET",
      params: { id },
      path: `/library/metadata/{id}`,
    }).pipe(server.as(Page));
    if (!isApproved(page.MediaContainer.Metadata?.[0], input)) {
      yield* note({ not_that_item: true });
      return yield* new NotThatItem({ approved: naming(input), id });
    }
    yield* toServer({
      ...who(account),
      method: "PUT",
      path: "/:/rate",
      query: { identifier: LIBRARY, key: id, rating: rating ?? -1 },
    });
    return {};
  })
);

/** What the person approving a rating reads: which item, how many stars, from which account. */
export const describeRatingLive = implementDescription(
  describeRating,
  (input: typeof rateItem.input.Type) =>
    input.rating === null
      ? `Clear your Plex rating of ${naming(input)}, ${fromAccount(input.account)}`
      : `Rate ${naming(input)} with ${input.rating / 2} of 5 stars on Plex, shown to others in your name, ${fromAccount(input.account)}`
);

const Created = container({
  Metadata: Schema.optionalKey(
    Schema.Array(Schema.Struct({ ratingKey: Schema.String }))
  ),
});

export const createPlaylistLive = implement(
  createPlaylist,
  ({ account, item_ids, title }) =>
    Effect.gen(function* create() {
      const machine = yield* machineId(account);
      const answer = yield* toServer({
        ...who(account),
        method: "POST",
        path: "/playlists",
        query: {
          smart: 0,
          title,
          type: "video",
          uri: itemsUri(machine, item_ids),
        },
      }).pipe(server.as(Created));
      const id = answer.MediaContainer.Metadata?.[0]?.ratingKey;
      if (id === undefined) {
        return yield* new UnexpectedAnswer({
          reason:
            "Plex made the playlist but did not say its id; look for it with watching::lists::list before trying again.",
          service: "plex",
        });
      }
      yield* note({ items: item_ids.length, playlist: id });
      return { id };
    })
);

export const renamePlaylistLive = implement(
  renamePlaylist,
  ({ account, id, title }) =>
    Effect.gen(function* rename() {
      yield* note({ playlist: id });
      yield* toServer({
        ...who(account),
        method: "PUT",
        params: { id },
        path: `/playlists/{id}`,
        query: { title },
      });
      return {};
    })
);

const Playlists = container({
  Metadata: Schema.optionalKey(
    Schema.Array(Schema.Struct({ title: Schema.String }))
  ),
});

// Others may see it, and nothing brings it back: the person's approval of exactly this call first,
// then a look whether the id is the playlist they read about.
export const deletePlaylistLive = implement(
  deletePlaylist,
  ({ account, id, name_now }) =>
    Effect.gen(function* remove() {
      yield* requirePersonApproval(deletePlaylist);
      yield* note({ playlist: id });
      const found = yield* toServer({
        ...who(account),
        method: "GET",
        params: { id },
        path: `/playlists/{id}`,
      }).pipe(server.as(Playlists));
      if (found.MediaContainer.Metadata?.[0]?.title !== name_now) {
        return yield* new NotThatPlaylist({ id });
      }
      yield* toServer({
        ...who(account),
        method: "DELETE",
        params: { id },
        path: `/playlists/{id}`,
      });
      return {};
    })
);

/** What the person approving a deletion reads. */
export const describeDeletePlaylistLive = implementDescription(
  describeDeletePlaylist,
  playlistDeletion.line
);

const Collections = container({
  Metadata: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        childCount: Schema.optionalKey(Schema.Finite),
        ratingKey: Schema.String,
        title: Schema.String,
      })
    )
  ),
});

export const listCollectionsLive = implement(
  listCollections,
  ({ account, library }) =>
    Effect.gen(function* collections() {
      const answer = yield* toServer({
        ...who(account),
        method: "GET",
        params: { library },
        path: `/library/sections/{library}/collections`,
      }).pipe(server.as(Collections));
      const found = (answer.MediaContainer.Metadata ?? []).map(
        ({ childCount, ratingKey, title }) => ({
          ...(childCount === undefined
            ? {}
            : { count: Math.round(childCount) }),
          id: ratingKey,
          title,
        })
      );
      yield* note({ collections: found.length, library });
      return { collections: found };
    })
);

export const listCollectionItemsLive = implement(
  listCollectionItems,
  ({ account, collection }) =>
    Effect.gen(function* items() {
      const machine = yield* machineId(account);
      const page = yield* toServer({
        ...who(account),
        method: "GET",
        params: { collection },
        path: `/library/collections/{collection}/children`,
        query: { includeGuids: 1 },
      }).pipe(server.as(Page));
      const found = page.MediaContainer.Metadata ?? [];
      yield* note({ collection, items: found.length });
      return { items: found.map((metadata) => toItem(metadata, machine)) };
    })
);

export const addToCollectionLive = implement(
  addToCollection,
  ({ account, collection, item_id }) =>
    Effect.gen(function* add() {
      const machine = yield* machineId(account);
      yield* note({ collection, item: item_id });
      yield* toServer({
        ...who(account),
        method: "PUT",
        params: { collection },
        path: `/library/collections/{collection}/items`,
        query: { uri: itemsUri(machine, [item_id]) },
      });
      return {};
    })
);

export const removeFromCollectionLive = implement(
  removeFromCollection,
  ({ account, collection, item_id }) =>
    Effect.gen(function* remove() {
      yield* note({ collection, item: item_id });
      yield* toServer({
        ...who(account),
        method: "DELETE",
        params: { collection, item_id },
        path: `/library/collections/{collection}/items/{item_id}`,
      });
      return {};
    })
);

export const libraryLive = [
  rateItemLive,
  describeRatingLive,
  createPlaylistLive,
  renamePlaylistLive,
  deletePlaylistLive,
  describeDeletePlaylistLive,
  listCollectionsLive,
  listCollectionItemsLive,
  addToCollectionLive,
  removeFromCollectionLive,
] as const;
