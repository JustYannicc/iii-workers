// What a person can do in a photo library that the photos backend contract does not carry, each
// with the contract it will keep: it refuses with NotOffered (`not_in_contract`), naming a
// library's own function that may do it, so a caller's code does not change the day the contract
// carries it. Its writes say whom they act for: those to the person's own library reach nobody
// else ("nobody_else"); sharing, partner sharing, renaming or deleting an album (which its members
// see) and joining or leaving a shared album reach other people as the person ("sends", with the
// approval they will ask for); deleting past the trash is for good ("deletes_for_good", with that
// approval too). Every write says why it refuses (`refuses`) and is answered by
// person-approval's `refusing`, asking nobody.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import {
  describeContract,
  describeId,
  NeedsPersonApproval,
} from "person-approval";

import {
  Album,
  AlbumId,
  cursor,
  Failure,
  library,
  Photo,
  PhotoId,
  PhotoPage,
  reads,
  writes,
} from "./parts.ts";
import { Day, Limit, Location, Moment, NextCursor } from "./shapes.ts";

const PhotoIds = Schema.Array(PhotoId)
  .check(Schema.isMinLength(1), Schema.isMaxLength(50))
  .annotate({ description: "Up to 50 photos, all of one library." });
const Count = Schema.Struct({
  count: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});
const Done = Schema.Struct({});
const page = { cursor, library, limit: Limit };
const notCarried = (description: string) =>
  `${description} Not in the photos backend contract: fails with NotOffered (not_in_contract), naming a library's own function that may do it.`;

/** Why a write refuses today (person-approval's `refusing` logs it). */
const REFUSES =
  "The photos backend contract does not carry it, so no library is asked: it fails with NotOffered (not_in_contract), naming a library's own function or pages that do it.";

/** A write to the person's own library: it reaches nobody else, and refuses while no library carries it. */
const ownWrite = {
  ...writes,
  onBehalf: "nobody_else" as const,
  refuses: REFUSES,
};

export const getOriginal = defineFunction({
  ...reads,
  description: notCarried(
    "Puts a photo's or video's original file into iii's storage worker, and answers where."
  ),
  error: Failure,
  id: "photos::originals::get",
  input: Schema.Struct({ id: PhotoId }),
  output: Schema.Struct({
    file: Schema.Struct({ bucket: Schema.String, key: Schema.String }),
  }),
});

export const listFavourites = defineFunction({
  ...reads,
  description: notCarried(
    "Lists the photos the person marked as favourites, the most recently added first."
  ),
  error: Failure,
  id: "photos::favourites::list",
  input: Schema.Struct(page),
  output: PhotoPage,
});

export const searchPlaces = defineFunction({
  ...reads,
  description: notCarried(
    "Finds photos taken at a place, such as a city or a landmark, as the library's own map finds them."
  ),
  error: Failure,
  id: "photos::places::search",
  input: Schema.Struct({
    ...page,
    place: Schema.String.check(Schema.isMinLength(1)),
  }),
  output: PhotoPage,
});

export const listPeople = defineFunction({
  ...reads,
  description: notCarried(
    "Lists the people and pets the library recognises in the person's photos."
  ),
  error: Failure,
  id: "photos::people::list",
  input: Schema.Struct(page),
  output: Schema.Struct({
    next_cursor: NextCursor,
    people: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        name: Schema.NullOr(Schema.String),
        photo_count: Schema.NullOr(
          Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
        ),
      })
    ),
  }),
});

export const listMemories = defineFunction({
  ...reads,
  description: notCarried(
    "Lists the memories and highlights the library made from the person's photos."
  ),
  error: Failure,
  id: "photos::memories::list",
  input: Schema.Struct(page),
  output: Schema.Struct({
    memories: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        photo_ids: Schema.Array(PhotoId),
        title: Schema.NullOr(Schema.String),
      })
    ),
    next_cursor: NextCursor,
  }),
});

export const trash = defineFunction({
  ...ownWrite,
  description: notCarried(
    "Moves photos to the library's trash, or restores them from it."
  ),
  error: Failure,
  id: "photos::trash",
  keeps: "The library's trash keeps the photos, and restore brings them back.",
  input: Schema.Struct({
    photo_ids: PhotoIds,
    restore: Schema.optionalKey(Schema.Boolean),
  }),
  output: Count,
});

/**
 * A deletion past the trash: it runs only on the person's approval of exactly that call, and
 * refuses before asking while no library carries it.
 */
const forGood = (id: string) => ({
  ...writes,
  approvalDescribe: describeId({ id }),
  error: Schema.Union([Failure, NeedsPersonApproval]),
  id,
  onBehalf: "deletes_for_good" as const,
  refuses: REFUSES,
});

export const deleteForGood = defineFunction({
  ...forGood("photos::delete"),
  description: notCarried(
    "Deletes photos for good, past the trash; they cannot be restored."
  ),
  input: Schema.Struct({ photo_ids: PhotoIds }),
  output: Count,
});

export const emptyTrash = defineFunction({
  ...forGood("photos::trash::empty"),
  description: notCarried(
    "Empties the library's trash: what is in it is deleted for good."
  ),
  input: Schema.Struct({ library }),
  output: Count,
});

/** What the person approving a deletion for good would read. They change nothing. */
export const describeDeleteForGood = describeContract(deleteForGood);
export const describeEmptyTrash = describeContract(emptyTrash);

export const update = defineFunction({
  ...ownWrite,
  description: notCarried(
    "Changes a photo's details: when and where it was taken, its description, whether it is a favourite."
  ),
  error: Failure,
  id: "photos::update",
  input: Schema.Struct({
    description: Schema.optionalKey(Schema.String),
    favourite: Schema.optionalKey(Schema.Boolean),
    id: PhotoId,
    location: Schema.optionalKey(Location),
    taken_at: Schema.optionalKey(Moment),
  }),
  output: Photo,
});

export const edit = defineFunction({
  ...ownWrite,
  description: notCarried(
    "Edits a photo: rotates it, or crops it to a part of it given as fractions of its width and height."
  ),
  error: Failure,
  id: "photos::edit",
  input: Schema.Struct({
    crop: Schema.optionalKey(
      Schema.Struct({
        bottom: Schema.Finite.check(
          Schema.isBetween({ maximum: 1, minimum: 0 })
        ),
        left: Schema.Finite.check(Schema.isBetween({ maximum: 1, minimum: 0 })),
        right: Schema.Finite.check(
          Schema.isBetween({ maximum: 1, minimum: 0 })
        ),
        top: Schema.Finite.check(Schema.isBetween({ maximum: 1, minimum: 0 })),
      })
    ),
    id: PhotoId,
    rotate: Schema.optionalKey(Schema.Literals([90, 180, 270])),
  }),
  output: Photo,
});

/**
 * A write that reaches other people as the person: it runs only on their approval of exactly
 * that call, and refuses before asking while no library carries it.
 */
const inTheirName = (id: string) => ({
  ...writes,
  approvalDescribe: describeId({ id }),
  error: Schema.Union([Failure, NeedsPersonApproval]),
  id,
  onBehalf: "sends" as const,
  refuses: REFUSES,
});

export const renameAlbum = defineFunction({
  ...inTheirName("photos::albums::rename"),
  description: notCarried(
    "Renames an album. An album the person shares shows its new name to its members: runs only on the person's approval of exactly this call."
  ),
  input: Schema.Struct({
    album_id: AlbumId,
    title: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(500)),
  }),
  output: Album,
});

export const deleteAlbum = defineFunction({
  ...inTheirName("photos::albums::delete"),
  description: notCarried(
    "Deletes an album; its photos stay in the library. An album the person shares is gone for its members too: runs only on the person's approval of exactly this call."
  ),
  input: Schema.Struct({ album_id: AlbumId }),
  output: Done,
});

export const joinSharedAlbum = defineFunction({
  ...inTheirName("photos::shared-albums::join"),
  description: notCarried(
    "Joins an album someone shared with the person, by the link they sent. Its owner and members see the person join: runs only on the person's approval of exactly this call."
  ),
  input: Schema.Struct({
    library,
    link: Schema.String.check(Schema.isMinLength(1)),
  }),
  output: Album,
});

export const leaveSharedAlbum = defineFunction({
  ...inTheirName("photos::shared-albums::leave"),
  description: notCarried(
    "Leaves an album someone shared with the person. Its owner and members see the person leave: runs only on the person's approval of exactly this call."
  ),
  input: Schema.Struct({ album_id: AlbumId }),
  output: Done,
});

export const share = defineFunction({
  ...inTheirName("photos::share"),
  description: notCarried(
    "Shares photos or an album with people, by their email addresses, as the person. Reaches other people: runs only on the person's approval of exactly this call."
  ),
  input: Schema.Struct({
    album_id: Schema.optionalKey(AlbumId),
    photo_ids: Schema.optionalKey(PhotoIds),
    with: Schema.Array(Schema.String.check(Schema.isMinLength(3)))
      .check(Schema.isMinLength(1), Schema.isMaxLength(50))
      .annotate({
        description: "The email addresses of the people to share with.",
      }),
  }),
  output: Schema.Struct({
    link: Schema.NullOr(Schema.String).annotate({
      description:
        "The link the people shared with open, when the library gives one.",
    }),
  }),
});

export const setPartnerSharing = defineFunction({
  ...inTheirName("photos::partner-sharing::update"),
  description: notCarried(
    "Invites a partner to see the person's library from a day on, or stops sharing with them (partner: null). Reaches another person: runs only on the person's approval of exactly this call."
  ),
  input: Schema.Struct({
    from: Schema.optionalKey(Day),
    library,
    partner: Schema.NullOr(Schema.String.check(Schema.isMinLength(3))).annotate(
      {
        description: "The partner's email address; null stops sharing.",
      }
    ),
  }),
  output: Done,
});

/** What approval-gate shows the person for a held call of each. */
export const describeShare = describeContract(share);
export const describePartnerSharing = describeContract(setPartnerSharing);
export const describeJoinSharedAlbum = describeContract(joinSharedAlbum);
export const describeRenameAlbum = describeContract(renameAlbum);
export const describeDeleteAlbum = describeContract(deleteAlbum);
export const describeLeaveSharedAlbum = describeContract(leaveSharedAlbum);
