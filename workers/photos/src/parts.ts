/* oxlint-disable no-redeclare, max-classes-per-file -- schemas share names with their types; the layer's own failures live together. */
// What the layer's contracts share: its own failures, a photo and an album as callers see them,
// and the fields every list and every id takes. contracts.ts and planned-contracts.ts build on it.
import { Schema } from "effect";
import { CallFailed } from "iii-effect/contract";

import {
  BackendAlbum,
  BackendPhoto,
  Cursor,
  LayerId,
  LibraryFailure,
  LibraryName,
  NextCursor,
  Partial,
} from "./shapes.ts";

/** An album of one library and photos (or a library named) of another. */
export class MixedLibraries extends Schema.TaggedError<MixedLibraries>()(
  "MixedLibraries",
  { album_library: Schema.String, other_library: Schema.String }
) {
  override get message() {
    return `The album is in ${this.album_library}; ${this.other_library} is another library. Photos move between libraries only by adding them again.`;
  }
}

/** The library named is not in the layer's settings. */
export class UnknownLibrary extends Schema.TaggedError<UnknownLibrary>()(
  "UnknownLibrary",
  { known: Schema.Array(Schema.String), library: Schema.String }
) {
  override get message() {
    return `No library ${this.library} in the photos settings; known: ${this.known.join(", ") || "none"}.`;
  }
}

/** The library's backend serves another version of the backend contract than the layer speaks. */
export class ContractMismatch extends Schema.TaggedError<ContractMismatch>()(
  "ContractMismatch",
  {
    backend: Schema.String,
    expected: Schema.String,
    library: Schema.String,
    speaks: Schema.NullOr(Schema.String).annotate({
      description:
        "What the backend says it speaks, such as photos-backend/2; unreadable when its answer could not be read; null when it serves no version.",
    }),
  }
) {
  override get message() {
    return `${this.backend}, behind ${this.library}, speaks ${this.speaks ?? "no version"} of the photos backend contract; the layer speaks ${this.expected}, so it is not called until the two match.`;
  }
}

/** An id given out by a library when it had another backend or account than now. */
export class ForeignId extends Schema.TaggedError<ForeignId>()("ForeignId", {
  id: Schema.String,
  library: Schema.String,
  reason: Schema.String,
}) {
  override get message() {
    return `${this.id} does not belong to ${this.library} as it is now: ${this.reason}.`;
  }
}

/** A cursor that is not one this list gave out, or no longer leads where it did. */
export class BadCursor extends Schema.TaggedError<BadCursor>()("BadCursor", {
  reason: Schema.String,
}) {
  override get message() {
    return `The cursor cannot be read on: ${this.reason}.`;
  }
}

/** What any `photos::*` call can fail with. */
export const Failure = Schema.Union([
  LibraryFailure,
  MixedLibraries,
  UnknownLibrary,
  ContractMismatch,
  ForeignId,
  BadCursor,
  CallFailed,
]);

export const library = Schema.optionalKey(
  LibraryName.annotate({
    description:
      "Which library, by its name in the photos settings, such as google-photos. Left out: the default library.",
  })
);
export const PhotoId = LayerId.annotate({
  description: "A photo's id, as photos::list, ::search or ::add answers it.",
});
export const AlbumId = LayerId.annotate({
  description: "An album's id, as photos::albums::list or ::create answers it.",
});

/** A photo or video, with the library it is in. */
export const Photo = Schema.Struct({
  ...BackendPhoto.fields,
  id: LayerId.annotate({
    description:
      "`<library>:<backend>:<account, or ->:<its own id>`; pass it back to any photos function.",
  }),
  library: Schema.String,
});
export type Photo = typeof Photo.Type;

export const Album = Schema.Struct({
  ...BackendAlbum.fields,
  id: LayerId,
  library: Schema.String,
});
export type Album = typeof Album.Type;

export const cursor = Schema.optionalKey(Cursor);

export const PhotoPage = Schema.Struct({
  next_cursor: NextCursor,
  partial: Partial,
  photos: Schema.Array(Photo),
});

export const reads = {
  guard: { facts: () => ({ effect: "read" as const }) },
  readOnly: true,
} as const;
export const writes = {
  guard: { facts: () => ({ effect: "write" as const }) },
} as const;
