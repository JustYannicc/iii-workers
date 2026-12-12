// What a person does to their library in Plex's apps beyond watching: rating, playlists and
// collections. Every function takes `account`, a linked Plex account's name.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import {
  describeContract,
  describeId,
  NeedsPersonApproval,
} from "person-approval/contract";
import { Item } from "watching/backend";

import { server } from "./service.ts";

const { account, Failure } = server;

const PlexId = Schema.String.check(Schema.isPattern(/^[0-9]{1,20}$/u)).annotate(
  { description: "A Plex item's id on the server (its ratingKey)." }
);

const Done = Schema.Struct({});

/** The item's id names another item than the title the person approved. */
export class NotThatItem extends Schema.TaggedError<NotThatItem>()(
  "NotThatItem",
  { id: Schema.String, title: Schema.String }
) {
  override get message() {
    return `Plex item ${this.id} is not "${this.title}": nothing was rated.`;
  }
}

const RATE = "plex::items::rate";

/**
 * A rating is an opinion in the person's name that others are shown (`onBehalf: "sends"`), so it
 * runs only after the person approves exactly this call in approval-gate (`person-approval`):
 * keep it in the deployment's `always_ask`. The title is an argument, so the person approves it
 * by name; the handler checks it is the item's before rating.
 */
export const rateItem = defineFunction({
  approvalDescribe: describeId({ id: RATE }),
  description:
    "Rates a film, show or episode on the person's server from 0 to 10 stars-times-two, as Plex's apps do; null clears the rating. A rating is shown to others in the person's name, so it runs only after the person approves exactly this call.",
  error: Schema.Union([Failure, NeedsPersonApproval, NotThatItem]),
  id: RATE,
  input: Schema.Struct({
    account,
    id: PlexId,
    rating: Schema.NullOr(
      Schema.Int.check(Schema.isBetween({ maximum: 10, minimum: 0 }))
    ).annotate({ description: "0 to 10 (a half star each); null clears it." }),
    title: Schema.NonEmptyString.annotate({
      description:
        "The item's title as Plex shows it (plex::items::get), shown to the person approving; a title that is not the item's is refused with NotThatItem.",
    }),
  }),
  onBehalf: "sends",
  output: Done,
});

/** What the person approving a rating reads; approval-gate calls it. It changes nothing. */
export const describeRating = describeContract(rateItem);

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
  onBehalf: "nobody_else",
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
  onBehalf: "nobody_else",
  output: Done,
});

export const deletePlaylist = defineFunction({
  description:
    "Deletes one of the person's playlists; the items in it stay in the library.",
  error: Failure,
  id: "plex::playlists::delete",
  input: Schema.Struct({ account, id: PlexId }),
  onBehalf: "nobody_else",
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
  onBehalf: "nobody_else",
  output: Done,
});

export const removeFromCollection = defineFunction({
  description: "Takes an item out of a collection; it stays in the library.",
  error: Failure,
  id: "plex::collection-items::remove",
  input: collectionChange,
  onBehalf: "nobody_else",
  output: Done,
});
