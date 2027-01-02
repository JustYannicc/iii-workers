// What a person does to their library in Plex's apps beyond watching: rating, playlists and
// collections. Every function takes `account`, a linked Plex account's name.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import {
  describeContract,
  describeId,
  NeedsPersonApproval,
} from "person-approval/contract";
import {
  approvalLine,
  asked,
  cutSized,
  line,
  takesOnly,
} from "person-approval/line";
import { Item } from "watching/backend";

import { NotThatPlaylist } from "./not-that-playlist.ts";
import { plexTv } from "./service.ts";

export { NotThatPlaylist } from "./not-that-playlist.ts";

const { account, Failure } = plexTv;

const PlexId = Schema.String.check(Schema.isPattern(/^[0-9]{1,20}$/u)).annotate(
  { description: "A Plex item's id on the server (its ratingKey)." }
);

const Done = Schema.Struct({});

/** The item's id names another item than the one the person approved. */
export class NotThatItem extends Schema.TaggedError<NotThatItem>()(
  "NotThatItem",
  { approved: Schema.String, id: Schema.String }
) {
  override get message() {
    return `Plex item ${this.id} is not ${this.approved}: nothing was rated.`;
  }
}

/** How the failure names the item that was approved: an episode by show, season and number. */
export const naming = ({
  episode,
  season,
  show,
  title,
  year,
}: {
  readonly episode?: number | undefined;
  readonly season?: number | undefined;
  readonly show?: string | undefined;
  readonly title: string;
  readonly year?: number | undefined;
}) =>
  show !== undefined && season !== undefined && episode !== undefined
    ? `"${title}", ${show} season ${season} episode ${episode}`
    : `"${title}" (${year})`;

/** Which item a rating names, for the person: an episode by show, season and number. */
const itemOf = ({
  episode,
  season,
  show,
  title,
  year,
}: Parameters<typeof naming>[0]) => {
  if (show !== undefined && season !== undefined && episode !== undefined) {
    return line`${cutSized(title)}, ${cutSized(show)} season ${season} episode ${episode}`;
  }
  return year === undefined
    ? cutSized(title)
    : line`${cutSized(title)} (${year})`;
};

/** The input of a rating, held to the line the person reads. */
export const rating = asked(
  Schema.Struct({
    account,
    id: PlexId,
    rating: Schema.NullOr(
      Schema.Int.check(Schema.isBetween({ maximum: 10, minimum: 0 }))
    ).annotate({ description: "0 to 10 (a half star each); null clears it." }),
    episode: Schema.optionalKey(
      Schema.Int.annotate({
        description: "For an episode: its number in the season.",
      })
    ),
    season: Schema.optionalKey(
      Schema.Int.annotate({ description: "For an episode: its season number." })
    ),
    show: Schema.optionalKey(
      Schema.NonEmptyString.annotate({
        description: "For an episode: its show's title.",
      })
    ),
    title: Schema.NonEmptyString.annotate({
      description:
        "The item's title as Plex shows it (plex::items::get), shown to the person approving.",
    }),
    year: Schema.optionalKey(
      Schema.Int.annotate({
        description: "For a film, show or season: its year, as Plex shows it.",
      })
    ),
  }),
  (input) =>
    approvalLine(
      input.rating === null
        ? line`Clear your Plex rating of ${itemOf(input)}`
        : line`Rate ${itemOf(input)} with ${input.rating / 2} of 5 stars on Plex, shown to others in your name`,
      { account: input.account, id: input.id }
    ),
  ({ episode, season, show, year }) => {
    const parts = [show, season, episode].filter((part) => part !== undefined);
    if (year !== undefined && parts.length > 0) {
      return "it names both a film and an episode: give year for a film, show or season, or show, season and episode for an episode";
    }
    return year === undefined && parts.length < 3
      ? "name the item so the person can tell it apart: year for a film, show or season, or show, season and episode for an episode"
      : undefined;
  }
);

const RATE = "plex::items::rate";

/**
 * A rating is an opinion in the person's name that others are shown (`onBehalf: "sends"`), so it
 * runs only after the person approves exactly this call in approval-gate (`person-approval`):
 * keep it in the deployment's `always_ask`. The item is named in its arguments (title and year, or
 * show, season and episode), so the person approves it by name, told apart from remakes and
 * other "Pilot"s; the handler checks every part against the item before rating.
 */
export const rateItem = defineFunction({
  title: "Rate something",
  approvalDescribe: describeId({ id: RATE }),
  description:
    "Rates a film, show or episode on the person's server from 0 to 10 stars-times-two, as Plex's apps do; null clears the rating. A rating is shown to others in the person's name, so it runs only after the person approves exactly this call.",
  error: Schema.Union([Failure, NeedsPersonApproval, NotThatItem]),
  id: RATE,
  input: rating.input,
  onBehalf: "sends",
  output: Done,
});

/** What the person approving a rating reads; approval-gate calls it. It changes nothing. */
export const describeRating = describeContract({
  ...rateItem,
  input: rating.described,
});

export const createPlaylist = defineFunction({
  title: "Create a playlist",
  description:
    "Makes a video playlist on the person's server with these items, in this order.",
  error: Failure,
  id: "plex::playlists::create",
  input: takesOnly(
    Schema.Struct({
      account,
      item_ids: Schema.Array(PlexId).check(Schema.isMinLength(1)),
      title: Schema.NonEmptyString,
    })
  ),
  onBehalf: "nobody_else",
  output: Schema.Struct({
    id: Schema.String.annotate({
      description: "The playlist's id; watching lists name it playlist:<id>.",
    }),
  }),
});

export const renamePlaylist = defineFunction({
  title: "Rename a playlist",
  description: "Gives one of the person's playlists another title.",
  error: Failure,
  id: "plex::playlists::rename",
  input: takesOnly(
    Schema.Struct({ account, id: PlexId, title: Schema.NonEmptyString })
  ),
  onBehalf: "nobody_else",
  output: Done,
});

const DELETE_PLAYLIST = "plex::playlists::delete";

/** The input of the change, held to the line the person reads. */
export const playlistDeletion = asked(
  Schema.Struct({
    account,
    id: PlexId,
    name_now: Schema.NonEmptyString.annotate({
      description:
        "The playlist's name as it is now (watching::lists::list): the person approving reads it, and nothing is deleted when it is called otherwise.",
    }),
  }),
  ({ account: named, id, name_now }) =>
    approvalLine(
      line`Delete the Plex playlist ${cutSized(name_now)} for good, also for anyone it is shared with. What is in it stays in the library`,
      { account: named, id }
    )
);

// Plex names no way to bring a playlist back, and one can be shared with others, whom the deletion
// takes it from: a send.
export const deletePlaylist = defineFunction({
  title: "Delete a playlist",
  approvalDescribe: describeId({ id: DELETE_PLAYLIST }),
  description:
    "Deletes one of the person's playlists for good, also for anyone it is shared with; the items in it stay in the library. Runs only after the person approves exactly this call, which names the playlist.",
  error: Schema.Union([Failure, NeedsPersonApproval, NotThatPlaylist]),
  id: DELETE_PLAYLIST,
  input: playlistDeletion.input,
  onBehalf: "sends",
  output: Done,
});

/** What the person approving a deletion reads; approval-gate calls it. It changes nothing. */
export const describeDeletePlaylist = describeContract({
  ...deletePlaylist,
  input: playlistDeletion.described,
});

export const Collection = Schema.Struct({
  count: Schema.optionalKey(Schema.Int),
  id: Schema.String,
  title: Schema.String,
});

export const listCollections = defineFunction({
  title: "List collections",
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

/** A container offset from a previous page, in decimal and safe to add to. */
export const ContainerCursor = Schema.String.check(
  Schema.isPattern(/^[1-9][0-9]{0,14}$/u)
);

export const listCollectionItems = defineFunction({
  title: "List what a collection holds",
  description: "What one collection holds.",
  error: Failure,
  id: "plex::collection-items::list",
  input: Schema.Struct({
    account,
    collection: PlexId,
    cursor: Schema.optionalKey(
      ContainerCursor.annotate({
        description:
          "The next_cursor from the previous page of this collection.",
      })
    ),
  }),
  output: Schema.Struct({
    items: Schema.Array(Item),
    next_cursor: Schema.NullOr(Schema.String).annotate({
      description:
        "Pass this as cursor for the next page of items, or stop when it is null.",
    }),
  }),
  readOnly: true,
});

const collectionChange = Schema.Struct({
  account,
  collection: PlexId,
  item_id: PlexId,
});

export const addToCollection = defineFunction({
  title: "Add to a collection",
  description: "Puts an item of the same library into a collection.",
  error: Failure,
  id: "plex::collection-items::add",
  input: takesOnly(collectionChange),
  onBehalf: "nobody_else",
  output: Done,
});

export const removeFromCollection = defineFunction({
  title: "Remove from a collection",
  description: "Takes an item out of a collection; it stays in the library.",
  error: Failure,
  id: "plex::collection-items::remove",
  input: takesOnly(collectionChange),
  keeps:
    "The item stays in the library and can be put in the collection again.",
  onBehalf: "nobody_else",
  output: Done,
});
