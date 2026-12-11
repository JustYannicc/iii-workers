// What a person does to their library in Plex's apps beyond watching: rating, playlists and
// collections. Every function takes `account`, a linked Plex account's name.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { Item } from "watching/backend";

import { server } from "./service.ts";

const { account, Failure } = server;

const PlexId = Schema.String.check(Schema.isPattern(/^[0-9]{1,20}$/u)).annotate(
  { description: "A Plex item's id on the server (its ratingKey)." }
);

const Done = Schema.Struct({});

export const rateItem = defineFunction({
  description:
    "Rates a film, show or episode on the person's server from 0 to 10 stars-times-two, as Plex's apps do; null clears the rating.",
  error: Failure,
  id: "plex::items::rate",
  input: Schema.Struct({
    account,
    id: PlexId,
    rating: Schema.NullOr(
      Schema.Int.check(Schema.isBetween({ maximum: 10, minimum: 0 }))
    ).annotate({ description: "0 to 10 (a half star each); null clears it." }),
  }),
  output: Done,
});

export const createPlaylist = defineFunction({
  description:
    "Makes a video playlist on the person's server with these items, in this order.",
  error: Failure,
  id: "plex::playlists::create",
  input: Schema.Struct({
    account,
    item_ids: Schema.Array(PlexId).check(Schema.isMinLength(1)),
    title: Schema.NonEmptyString,
  }),
  output: Schema.Struct({
    id: Schema.String.annotate({
      description: "The playlist's id; watching lists name it playlist:<id>.",
    }),
  }),
});

export const renamePlaylist = defineFunction({
  description: "Gives one of the person's playlists another title.",
  error: Failure,
  id: "plex::playlists::rename",
  input: Schema.Struct({ account, id: PlexId, title: Schema.NonEmptyString }),
  output: Done,
});

export const deletePlaylist = defineFunction({
  description:
    "Deletes one of the person's playlists; the items in it stay in the library.",
  error: Failure,
  id: "plex::playlists::delete",
  input: Schema.Struct({ account, id: PlexId }),
  output: Done,
});

export const Collection = Schema.Struct({
  count: Schema.optionalKey(Schema.Int),
  id: Schema.String,
  title: Schema.String,
});

export const listCollections = defineFunction({
  description: "The collections in one library of the person's server.",
  error: Failure,
  id: "plex::collections::list",
  input: Schema.Struct({
    account,
    library: Schema.String.check(Schema.isPattern(/^[0-9]{1,10}$/u)).annotate({
      description: "The library's id from plex::libraries::list.",
    }),
  }),
  output: Schema.Struct({ collections: Schema.Array(Collection) }),
  readOnly: true,
});

export const listCollectionItems = defineFunction({
  description: "What one collection holds.",
  error: Failure,
  id: "plex::collection-items::list",
  input: Schema.Struct({ account, collection: PlexId }),
  output: Schema.Struct({ items: Schema.Array(Item) }),
  readOnly: true,
});

const collectionChange = Schema.Struct({
  account,
  collection: PlexId,
  item_id: PlexId,
});

export const addToCollection = defineFunction({
  description: "Puts an item of the same library into a collection.",
  error: Failure,
  id: "plex::collection-items::add",
  input: collectionChange,
  output: Done,
});

export const removeFromCollection = defineFunction({
  description: "Takes an item out of a collection; it stays in the library.",
  error: Failure,
  id: "plex::collection-items::remove",
  input: collectionChange,
  output: Done,
});
