/* oxlint-disable no-redeclare -- schemas share names with their types. */
// What every caller uses: one photo library, whatever library is behind it. A caller never names
// a backend; the layer's settings route each call to a library, and ids it answers lead back to
// theirs. Another worker imports these (`import { add } from "photos/contracts"`).
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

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
import {
  AccountName,
  Day,
  FileInput,
  LayerId,
  Limit,
  LibraryName,
  Location,
  Moment,
  NextCursor,
  Partial,
  WorkerName,
} from "./shapes.ts";

export {
  BackendFailed,
  LibraryRefused,
  OutcomeUnknown,
  LibraryUnavailable,
  NeedsPerson,
  NotFound,
  NotOffered,
} from "./shapes.ts";
export {
  Album,
  BadCursor,
  ContractMismatch,
  Failure,
  ForeignId,
  MixedLibraries,
  Photo,
  UnknownLibrary,
} from "./parts.ts";
export {
  deleteAlbum,
  deleteForGood,
  describeDeleteAlbum,
  describeJoinSharedAlbum,
  describeLeaveSharedAlbum,
  describePartnerSharing,
  describeRenameAlbum,
  describeShare,
  edit,
  emptyTrash,
  getOriginal,
  joinSharedAlbum,
  leaveSharedAlbum,
  listFavourites,
  listMemories,
  listPeople,
  renameAlbum,
  searchPlaces,
  setPartnerSharing,
  share,
  trash,
  update,
} from "./planned-contracts.ts";

export const add = defineFunction({
  callerBound: {
    no: "The photo's record and photos::on-added keep who added it, so the gate's name stands in added_by. That does no harm: nothing here decides by it, and the photo goes to the same library whoever adds it.",
  },
  ...writes,
  description:
    "Adds a photo or video to the person's photo library, optionally into an album, and raises photos::on-added. The bytes come inline as base64 or from iii's storage worker.",
  error: Failure,
  id: "photos::add",
  // A photo into the person's own library: it reaches nobody else.
  onBehalf: "nobody_else",
  input: Schema.Struct({
    album_id: Schema.optionalKey(
      AlbumId.annotate({
        description:
          "Put it in this album too; the photo goes to the album's library.",
      })
    ),
    description: Schema.optionalKey(Schema.String),
    file: FileInput,
    filename: Schema.String.check(Schema.isMinLength(1)).annotate({
      description: "Such as IMG_0001.jpg.",
    }),
    library,
    location: Schema.optionalKey(Location),
    taken_at: Schema.optionalKey(
      Moment.annotate({ description: "When it was taken, RFC 3339." })
    ),
  }),
  output: Photo,
});

export const get = defineFunction({
  ...reads,
  description:
    "Reads one photo or video: kind, file name, when taken, size, description, link.",
  error: Failure,
  id: "photos::get",
  input: Schema.Struct({ id: PhotoId }),
  output: Photo,
});

export const list = defineFunction({
  ...reads,
  description:
    "Lists the person's photos and videos, the most recently added first, or those of one album. partial says when a library shows only part of itself, and how the rest will be reached.",
  error: Failure,
  id: "photos::list",
  input: Schema.Struct({
    album_id: Schema.optionalKey(AlbumId),
    library,
    cursor,
    limit: Limit,
  }),
  output: PhotoPage,
});

export const search = defineFunction({
  ...reads,
  description:
    "Finds photos and videos by words (people, places, things, as the library's own search box takes them), by kind, and by the days they were taken.",
  error: Failure,
  id: "photos::search",
  input: Schema.Struct({
    from: Schema.optionalKey(Day),
    library,
    cursor,
    limit: Limit,
    text: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1))),
    to: Schema.optionalKey(Day),
    type: Schema.optionalKey(Schema.Literals(["PHOTO", "VIDEO"])),
  }),
  output: PhotoPage,
});

export const listAlbums = defineFunction({
  ...reads,
  description: "Lists the person's albums.",
  error: Failure,
  id: "photos::albums::list",
  input: Schema.Struct({ cursor, library, limit: Limit }),
  output: Schema.Struct({
    albums: Schema.Array(Album),
    next_cursor: NextCursor,
    partial: Partial,
  }),
});

export const createAlbum = defineFunction({
  ...writes,
  description: "Makes an album in the person's photo library.",
  error: Failure,
  id: "photos::albums::create",
  onBehalf: "nobody_else",
  input: Schema.Struct({
    library,
    title: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(500)),
  }),
  output: Album,
});

const Members = Schema.Struct({
  album_id: AlbumId,
  photo_ids: Schema.Array(PhotoId)
    .check(Schema.isMinLength(1), Schema.isMaxLength(50))
    .annotate({ description: "Up to 50 photos, all of the album's library." }),
});

export const addToAlbum = defineFunction({
  ...writes,
  description: "Puts photos into an album.",
  error: Failure,
  id: "photos::albums::add",
  // An album of the person's own library; the photos layer shares nothing (photos::share refuses).
  onBehalf: "nobody_else",
  input: Members,
  output: Schema.Struct({
    count: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  }),
});

export const removeFromAlbum = defineFunction({
  ...writes,
  description: "Takes photos out of an album; they stay in the library.",
  error: Failure,
  id: "photos::albums::remove",
  onBehalf: "nobody_else",
  input: Members,
  output: Schema.Struct({
    count: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  }),
});

export const listLibraries = defineFunction({
  ...reads,
  description:
    "Lists the photo libraries the layer routes to, from its settings, and which is the default.",
  error: Failure,
  id: "photos::libraries::list",
  input: Schema.Struct({ cursor, limit: Limit }),
  output: Schema.Struct({
    default: LibraryName,
    libraries: Schema.Array(
      Schema.Struct({
        account: Schema.NullOr(AccountName),
        backend: WorkerName,
        name: LibraryName,
      })
    ),
    next_cursor: NextCursor,
  }),
});

/** What photos::on-added carries: ids only, never what the photo shows or is called. */
export const Added = Schema.Struct({
  at: Moment.annotate({
    description: "When the layer learned of it, RFC 3339.",
  }),
  library: LibraryName,
  added_by: Schema.NullOr(Schema.String).annotate({
    description:
      "The worker that called photos::add, as the engine named the call's caller; null when the photo was found in the library, or the engine named no caller.",
  }),
  event_id: LayerId.annotate({
    description:
      "The same for every raise of this event, in every copy of the worker: the photo's id, as a photo is added once. Deduplicate on it.",
  }),
  photo_id: LayerId.annotate({ description: "Read it with photos::get." }),
  source: Schema.Literals(["add", "library"]).annotate({
    description:
      "add: through photos::add; library: seen in the library, added there some other way.",
  }),
});

export const onAdded = defineFunction({
  description:
    "Raised when a photo is added: through photos::add at once, and for photos added in the library some other way within watchSeconds while something observes this; not every one (the README names examples), so an observer that must not miss a photo also reads photos::list. Raised until it lands, at most raiseAttempts times when raises may have landed; deduplicate on event_id. Carries ids; read the photo with photos::get.",
  id: "photos::on-added",
  input: Added,
  output: Schema.Struct({}),
  private: true,
});

/** Why a look did not end with everything raised and recorded, or that it was a first look. */
export const LookCode = Schema.Literals([
  "starting_point",
  "due_full",
  "raise_failed",
  "gave_up",
  "record_failed",
]).annotate({
  description:
    "starting_point: the look recorded what is there and raised nothing for it: the library's first look, or one that found none of the photos it listed last time among the newest (that many added, or the rest deleted). due_full: the events waiting for the library reached maxDue, so the look took in only the oldest new photos there was room for and held its place above the rest, which a look finds once the list drains. raise_failed: a raise did not land (refused by the engine: it stays due, not counted; or it timed out and may have landed: counted toward raiseAttempts) and is raised again next look. gave_up: events raised raiseAttempts times that may have landed, none of those raises still out, were taken off the due list for good, their photos recorded as seen; each is in given_up. record_failed: the record could not be read or written (the state worker away or slow, or lost races); what this look raised stays due and is raised again, and a look that could not read it failed.",
});

export const look = defineFunction({
  ...writes,
  description:
    "Looks at one library now for photos added there some other way, and raises photos::on-added for each, with what is due. The watcher runs it every watchSeconds while something observes photos::on-added; the first look at a library records what is there and raises nothing.",
  error: Failure,
  id: "photos::libraries::look",
  // Writes only this worker's own record; the events it raises carry ids to observers.
  onBehalf: "nobody_else",
  input: Schema.Struct({ library }),
  output: Schema.Struct({
    code: Schema.optionalKey(LookCode),
    due: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
      description: "Events still waiting to be raised after this look.",
    }),
    given_up: Schema.Array(LayerId).annotate({
      description:
        "The event_id of each event this look gave up on: raised raiseAttempts times, each time possibly landing, and taken off the due list for good.",
    }),
    raised: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
      description: "Events this look raised that the engine took.",
    }),
  }),
});
