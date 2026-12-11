import { UnexpectedAnswer } from "connect/service";
// Rating, playlists and collections on the person's server: one or two requests each, through
// connect.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import {
  addToCollection,
  createPlaylist,
  deletePlaylist,
  listCollectionItems,
  listCollections,
  rateItem,
  removeFromCollection,
  renamePlaylist,
} from "./library.contracts.ts";
import { container, machineId, Page, toItem } from "./plex.ts";
import { server } from "./service.ts";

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

export const rateItemLive = implement(rateItem, ({ account, id, rating }) =>
  Effect.gen(function* rate() {
    yield* note({ item: id, rating });
    yield* server.send({
      ...who(account),
      method: "PUT",
      path: "/:/rate",
      query: { identifier: LIBRARY, key: id, rating: rating ?? -1 },
    });
    return {};
  })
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
      const answer = yield* server
        .send({
          ...who(account),
          method: "POST",
          path: "/playlists",
          query: {
            smart: 0,
            title,
            type: "video",
            uri: itemsUri(machine, item_ids),
          },
        })
        .pipe(server.as(Created));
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
      yield* server.send({
        ...who(account),
        method: "PUT",
        path: `/playlists/${id}`,
        query: { title },
      });
      return {};
    })
);

export const deletePlaylistLive = implement(deletePlaylist, ({ account, id }) =>
  Effect.gen(function* remove() {
    yield* note({ playlist: id });
    yield* server.send({
      ...who(account),
      method: "DELETE",
      path: `/playlists/${id}`,
    });
    return {};
  })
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
      const answer = yield* server
        .send({
          ...who(account),
          method: "GET",
          path: `/library/sections/${library}/collections`,
        })
        .pipe(server.as(Collections));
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
      const page = yield* server
        .send({
          ...who(account),
          method: "GET",
          path: `/library/collections/${collection}/children`,
          query: { includeGuids: 1 },
        })
        .pipe(server.as(Page));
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
      yield* server.send({
        ...who(account),
        method: "PUT",
        path: `/library/collections/${collection}/items`,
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
      yield* server.send({
        ...who(account),
        method: "DELETE",
        path: `/library/collections/${collection}/items/${item_id}`,
      });
      return {};
    })
);

export const libraryLive = [
  rateItemLive,
  createPlaylistLive,
  renamePlaylistLive,
  deletePlaylistLive,
  listCollectionsLive,
  listCollectionItemsLive,
  addToCollectionLive,
  removeFromCollectionLive,
] as const;
