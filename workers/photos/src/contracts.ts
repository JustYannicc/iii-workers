/* oxlint-disable no-redeclare -- schemas share names with their types. */
// What every caller uses: one photo library, whatever library is behind it. A caller never names
// a backend; the layer's settings route each call to a library, and ids it answers lead back to
// theirs. Another worker imports these (`import { add } from "photos/contracts"`).
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { takesOnly } from "person-approval/line";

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
  Shown,
  WorkerName,
} from "./shapes.ts";

export {
  BackendFailed,
  LibraryRefused,
  OutcomeUnknown,
  LibraryUnavailable,
  NeedsPerson,
  NotAsApproved,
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
  addToAlbum,
  describeAddToAlbum,
  describeRemoveFromAlbum,
  removeFromAlbum,
} from "./member-contracts.ts";

export const add = defineFunction({
  title: "Add a photo or video",
  callerBound: {
    no: "photos::on-added says who added it, so the gate's name stands in added_by. That does no harm: nothing here decides by it, and the photo goes to the same library whoever adds it.",
  },
  ...writes,
  description:
    "Adds a photo or video to the person's photo library and raises photos::on-added. The bytes come inline as base64 or from iii's storage worker. To put it into an album, call photos::albums::add with the photo this answers: that asks the person, since the album may be shared.",
  error: Failure,
  id: "photos::add",
  // A photo into the person's own library. It names nobody and no album; what their own Google Photos
  // settings share by themselves (an album that adds people's photos, partner sharing) still applies.
  onBehalf: "nobody_else",
  input: takesOnly(
    Schema.Struct({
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
    })
  ),
  output: Photo,
});

export const get = defineFunction({
  title: "Show a photo's details",
  ...reads,
  description:
    "Reads one photo or video: kind, file name, when taken, size, description, link.",
  error: Failure,
  id: "photos::get",
  input: Schema.Struct({ id: PhotoId }),
  output: Photo,
});

export const view = defineFunction({
  title: "Look at a photo",
  byNameOnly:
    "It shows a person's own photo, so a deployment says in which chats an agent may look.",
  description:
    "Shows you one photo: answers it as a picture you can see, at most 1024 pixels on its longer side, without the place, time or camera in its file. The picture goes to the company whose model you run on and stays in this chat. One photo a call; a video is refused. Find its id with photos::list or photos::search.",
  error: Failure,
  guard: reads.guard,
  id: "photos::view",
  input: Schema.Struct({ id: PhotoId }),
  output: Shown,
});

/** The one thing the layer names though its backend contract does not carry it: a library's own function does it. */
export const getOriginal = defineFunction({
  title: "Save a photo's original file",
  ...reads,
  description:
    "Puts a photo's or video's original file into iii's storage worker, and answers where. Not in the photos backend contract: fails with NotOffered (not_in_contract), naming a library's own function that does it.",
  error: Failure,
  id: "photos::originals::get",
  input: Schema.Struct({ id: PhotoId }),
  output: Schema.Struct({
    file: Schema.Struct({ bucket: Schema.String, key: Schema.String }),
  }),
});

export const list = defineFunction({
  title: "List photos and videos",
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
  title: "Search photos and videos",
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
  title: "List albums",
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
  title: "Create an album",
  ...writes,
  description: "Makes an album in the person's photo library.",
  error: Failure,
  id: "photos::albums::create",
  onBehalf: "nobody_else",
  input: takesOnly(
    Schema.Struct({
      library,
      title: Schema.String.check(
        Schema.isMinLength(1),
        Schema.isMaxLength(500)
      ),
    })
  ),
  output: Album,
});

export const listLibraries = defineFunction({
  title: "List photo libraries",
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
    description: "When the library had it, RFC 3339.",
  }),
  library: LibraryName,
  added_by: Schema.NullOr(Schema.String).annotate({
    description:
      "The worker that called photos::add, as the engine named the call's caller; null when the engine named no caller.",
  }),
  event_id: LayerId.annotate({
    description: "The photo's id, as a photo is added once. Deduplicate on it.",
  }),
  photo_id: LayerId.annotate({ description: "Read it with photos::get." }),
  source: Schema.Literal("add").annotate({
    description: "Always add: the photo came through photos::add.",
  }),
});

export const onAdded = defineFunction({
  description:
    "Raised once when photos::add has added a photo. Never for a photo added in the library some other way, and a raise that fails is not tried again, so an observer that must not miss a photo also reads photos::list. Carries ids; read the photo with photos::get.",
  id: "photos::on-added",
  input: Added,
  output: Added,
  private: true,
});
