// The backend contract: what a worker serves to be a library behind `photos`, the way a
// `judge-<x>` worker serves `judge-<x>::evaluate` behind `judge`. A library worker builds these
// with its own name (`backend("google-photos")`), implements each, and serves them; the layer
// calls `<worker>::photos::<verb>` for the library its settings route a call to: the layer's own
// name, which a library worker keeps for this contract and nothing else of its own. Each is marked
// internal, so default listings show callers the layer's `photos::*`; it only hides them, and a
// backend's own permissions decide who else may call them.
//
// The contract has a name and a version, `photos-backend/2`: a backend answers
// `<worker>::photos::version` with both, and the layer calls a backend only when they are its own.
// An addition a backend may ignore (a new optional field, a new function) keeps the version;
// anything else raises it.
//
// What every function of the contract shares:
// - `account`: the account the library entry in the layer's settings names; left out, the
//   backend's default.
// - lists page: `limit` (up to 100) and `cursor`, the `next_cursor` of the page before, opaque.
// - ids are the library's own (`BackendId`): letters, digits, `-` and `_`.
// - failures are `LibraryFailure`: a backend maps its own into these. What it cannot do yet is
//   `NotOffered`, naming the route planned, never a silent empty answer.
// - a change to an album (`albums::add`, `albums::remove`) may be seen by whoever shares it: the
//   layer asks the person, and the backend's handler starts with `yield* fromLayer()`
//   (photos/layer-only), then fails with `NotAsApproved` unless the album and each photo are called
//   what the call says.
// - an answer that covers only part of the library says so in `partial`.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { takesOnly } from "person-approval/line";

import {
  AccountName,
  BackendAlbum,
  BackendId,
  BackendPhoto,
  Day,
  FileInput,
  LibraryFailure,
  Location,
  Moment,
  NotAsApproved,
  Partial,
  Shown,
} from "./shapes.ts";

/** The contract a backend serves, and the version of it this layer speaks. */
export const CONTRACT = { contract: "photos-backend", version: 2 } as const;

/** The worker names a backend may have: a plain worker name, so ids never leave its namespace. */
export { WorkerName as BackendWorker } from "./shapes.ts";

// Optional fields of the contract admit undefined, so the layer passes what it was given as is.
const account = Schema.optional(
  AccountName.annotate({
    description: "The library's account, as the layer's settings name it.",
  })
);
const read = {
  guard: { facts: () => ({ effect: "read" as const }) },
  internal: true,
  readOnly: true,
} as const;
// Showing a picture changes nothing either, but no mark opens it to agents: a deployment names the
// worker's function, or nobody's agent sees a photo.
const show = {
  byNameOnly:
    "It shows a person's photo; agents go through photos::view, where the deployment allows it.",
  guard: read.guard,
  internal: true,
} as const;
// Adding a photo and making an album change the person's own library: they name nobody. What the
// person's own settings at the service share by themselves still applies.
const write = {
  guard: { facts: () => ({ effect: "write" as const }) },
  internal: true,
  onBehalf: "nobody_else",
} as const;

const limit = Schema.optional(
  Schema.Int.check(Schema.isBetween({ maximum: 100, minimum: 1 }))
);
// A backend's own cursor, capped so the layer's, which carries it, stays within what it takes back.
// Printable ASCII without space, quote or backslash, which JSON and base64 keep the same size.
const BackendCursor = Schema.String.check(
  Schema.isPattern(/^[\u0021\u0023-\u005B\u005D-\u007E]{1,2048}$/u)
).annotate({
  description:
    "next_cursor of the page before, as the backend gave it: up to 2048 printable ASCII characters, no space, quote or backslash.",
});
const cursor = Schema.optional(BackendCursor);
const NextBackendCursor = Schema.NullOr(BackendCursor).annotate({
  description:
    "The cursor of the next page, up to 2048 characters; null on the last page.",
});

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

const PhotoPage = Schema.Struct({
  next_cursor: NextBackendCursor,
  partial: Partial,
  photos: Schema.Array(BackendPhoto),
});
/** An album and photos of it as the person was told they are called; empty where one has no name. */
const Members = Schema.Struct({
  account,
  album_id: BackendId,
  album_title: Schema.String,
  photos: Schema.Array(
    Schema.Struct({ filename: Schema.String, id: BackendId })
  ).check(Schema.isMinLength(1), Schema.isMaxLength(50)),
});
/** A change to an album, which the layer's function `approver` asked the person for. */
const approved = (approver: string) => ({
  ...write,
  approvedBy: approver,
  error: Schema.Union([...LibraryFailure.members, NotAsApproved]),
  input: takesOnly(Members),
  onBehalf: "sends" as const,
  output: Schema.Struct({ count: Count }),
});

/** The functions a library worker named `worker` serves. */
export const backend = (worker: string) => {
  const id = (verb: string) => `${worker}::photos::${verb}`;
  return {
    add: defineFunction({
      ...write,
      description: `Adds a photo or video to the ${worker} library. Called by photos::add.`,
      error: LibraryFailure,
      id: id("add"),
      input: takesOnly(
        Schema.Struct({
          account,
          description: Schema.optional(Schema.String),
          file: FileInput,
          filename: Schema.String.check(Schema.isMinLength(1)),
          location: Schema.optional(Location),
          taken_at: Schema.optional(Moment),
        })
      ),
      output: BackendPhoto,
    }),
    addToAlbum: defineFunction({
      ...approved("photos::albums::add"),
      description: `Puts photos into an album of the ${worker} library. Called by photos::albums::add alone, on the person's approval; compares the names it is given before it changes anything.`,
      id: id("albums::add"),
    }),
    createAlbum: defineFunction({
      ...write,
      description: `Makes an album in the ${worker} library. Called by photos::albums::create.`,
      error: LibraryFailure,
      id: id("albums::create"),
      input: takesOnly(
        Schema.Struct({
          account,
          title: Schema.String.check(
            Schema.isMinLength(1),
            Schema.isMaxLength(500)
          ),
        })
      ),
      output: BackendAlbum,
    }),
    get: defineFunction({
      ...read,
      description: `Reads one photo of the ${worker} library. Called by photos::get.`,
      error: LibraryFailure,
      id: id("get"),
      input: Schema.Struct({ account, id: BackendId }),
      output: BackendPhoto,
    }),
    list: defineFunction({
      ...read,
      description: `Lists photos of the ${worker} library, the most recently added first, or those of one album. Called by photos::list.`,
      error: LibraryFailure,
      id: id("list"),
      input: Schema.Struct({
        account,
        album_id: Schema.optional(BackendId),
        limit,
        cursor,
      }),
      output: PhotoPage,
    }),
    listAlbums: defineFunction({
      ...read,
      description: `Lists albums of the ${worker} library. Called by photos::albums::list.`,
      error: LibraryFailure,
      id: id("albums::list"),
      input: Schema.Struct({ account, cursor, limit }),
      output: Schema.Struct({
        albums: Schema.Array(BackendAlbum),
        next_cursor: NextBackendCursor,
        partial: Partial,
      }),
    }),
    removeFromAlbum: defineFunction({
      ...approved("photos::albums::remove"),
      description: `Takes photos out of an album of the ${worker} library; they stay in the library. Called by photos::albums::remove alone, on the person's approval; compares the names it is given before it changes anything.`,
      id: id("albums::remove"),
    }),
    search: defineFunction({
      ...read,
      description: `Finds photos of the ${worker} library by words, kind and days taken. Called by photos::search.`,
      error: LibraryFailure,
      id: id("search"),
      input: Schema.Struct({
        account,
        from: Schema.optional(Day),
        limit,
        cursor,
        text: Schema.optional(Schema.String.check(Schema.isMinLength(1))),
        to: Schema.optional(Day),
        type: Schema.optional(Schema.Literals(["PHOTO", "VIDEO"])),
      }),
      output: PhotoPage,
    }),
    view: defineFunction({
      ...show,
      description: `Answers one photo of the ${worker} library as a small picture, made with photos/picture. A video is refused. Called by photos::view.`,
      error: LibraryFailure,
      id: id("view"),
      input: Schema.Struct({ account, id: BackendId }),
      output: Shown,
    }),
    version: defineFunction({
      ...read,
      description: `Says which contract and version ${worker} serves as a photos library: photos-backend/2. The layer calls it before the others.`,
      id: id("version"),
      input: Schema.Struct({}),
      output: Schema.Struct({
        contract: Schema.Literal("photos-backend"),
        version: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
      }),
    }),
  };
};
export type Backend = ReturnType<typeof backend>;

/**
 * The contracts every library worker serves, under its own name: what check:worker holds a worker
 * that imports `photos/backend` to (it serves every one).
 */
export const backendContracts = backend;
