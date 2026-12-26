/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The Library API's answers as this worker reads them, and the shapes its functions answer.
// Google writes int64 counts and sizes as strings in JSON; they become numbers here.
import { Id } from "connect/service";
import { Schema } from "effect";

import { library } from "./service.ts";

export const { Failure: LibraryFailure, account: libraryAccount } = library;

export const AlbumId = Id.annotate({
  description:
    "An album's id, as google-photos::albums::create or ::list answer it.",
});
export const ItemId = Id.annotate({
  description:
    "A media item's id, as google-photos::library-items::list or ::search answer it.",
});

/** An item as a change names it: its file name tells the person which it is. */
export const theItem = Schema.Struct({
  filename: Schema.String.annotate({
    description: "Its file name now; empty when it has none.",
  }),
  id: ItemId,
});

/** What the person approved is called otherwise in Google Photos now, so nothing was changed. */
export class NotAsApproved extends Schema.TaggedError<NotAsApproved>()(
  "NotAsApproved",
  { id: Schema.String, what: Schema.Literals(["album", "item"]) }
) {
  override get message() {
    return `Nothing was changed: the ${this.what} ${this.id} is not as the call says. Read it again and ask with what it says now.`;
  }
}

export const NextPage = Schema.NullOr(Schema.String).annotate({
  description:
    "Pass as page_token to read the next page; null on the last page.",
});
export const PageToken = Schema.optionalKey(
  Schema.String.annotate({
    description: "next_page_token of the page before, to read the next one.",
  })
);

const Text = Schema.optionalKey(Schema.String);

// https://developers.google.com/photos/library/reference/rest/v1/albums#Album
export const GoogleAlbum = Schema.Struct({
  coverPhotoBaseUrl: Text,
  coverPhotoMediaItemId: Text,
  // As the contracts have it: one that is no id fails as an answer that cannot be read, which says of a
  // new album that it may be there.
  id: AlbumId,
  isWriteable: Schema.optionalKey(Schema.Boolean),
  mediaItemsCount: Text,
  productUrl: Text,
  title: Text,
});

// https://developers.google.com/photos/library/reference/rest/v1/mediaItems#MediaItem
export const GoogleItem = Schema.Struct({
  baseUrl: Text,
  description: Text,
  filename: Text,
  id: Schema.String,
  mediaMetadata: Schema.optionalKey(
    Schema.Struct({
      creationTime: Text,
      height: Text,
      photo: Schema.optionalKey(Schema.Unknown),
      video: Schema.optionalKey(Schema.Unknown),
      width: Text,
    })
  ),
  mimeType: Text,
  productUrl: Text,
});

/** An int64 as Google writes it, such as "4032", as a number; null when absent or not one. */
export const intOf = (value: string | undefined): number | null => {
  const number = Number(value ?? Number.NaN);
  return Number.isSafeInteger(number) ? number : null;
};

// Google's base URLs (an item's bytes, an album's cover) are left out of every answer: whoever
// holds one may be able to fetch the bytes, so they are treated as a credential, never handed on.
export const Album = Schema.Struct({
  cover_item_id: Schema.NullOr(Schema.String),
  id: Schema.String,
  item_count: Schema.NullOr(Schema.Int),
  link: Schema.NullOr(Schema.String).annotate({
    description:
      "Where a person opens the album in Google Photos, signed in to the account.",
  }),
  title: Schema.NullOr(Schema.String),
  writable: Schema.Boolean.annotate({
    description: "This app may add media items to it.",
  }),
});
export type Album = typeof Album.Type;

export const albumOf = (album: typeof GoogleAlbum.Type): Album => ({
  cover_item_id: album.coverPhotoMediaItemId ?? null,
  id: album.id,
  // Google leaves the count out of an empty album.
  item_count: intOf(album.mediaItemsCount ?? "0"),
  link: album.productUrl ?? null,
  title: album.title ?? null,
  writable: album.isWriteable ?? false,
});

export const LibraryItem = Schema.Struct({
  created_at: Schema.NullOr(Schema.String).annotate({
    description: "When it was taken, not uploaded.",
  }),
  description: Schema.NullOr(Schema.String),
  filename: Schema.NullOr(Schema.String),
  height: Schema.NullOr(Schema.Int),
  id: Schema.String,
  link: Schema.NullOr(Schema.String).annotate({
    description:
      "Where a person opens it in Google Photos, signed in to the account.",
  }),
  mime_type: Schema.NullOr(Schema.String),
  type: Schema.Literals(["PHOTO", "VIDEO", "UNKNOWN"]),
  width: Schema.NullOr(Schema.Int),
});
export type LibraryItem = typeof LibraryItem.Type;

const typeOf = (metadata: (typeof GoogleItem.Type)["mediaMetadata"]) => {
  if (metadata?.photo !== undefined) {
    return "PHOTO" as const;
  }
  return metadata?.video === undefined
    ? ("UNKNOWN" as const)
    : ("VIDEO" as const);
};

export const itemOf = (item: typeof GoogleItem.Type): LibraryItem => ({
  created_at: item.mediaMetadata?.creationTime ?? null,
  description: item.description ?? null,
  filename: item.filename ?? null,
  height: intOf(item.mediaMetadata?.height),
  id: item.id,
  link: item.productUrl ?? null,
  mime_type: item.mimeType ?? null,
  type: typeOf(item.mediaMetadata),
  width: intOf(item.mediaMetadata?.width),
});

// https://developers.google.com/photos/library/reference/rest/v1/albums/list
export const AlbumPage = Schema.Struct({
  albums: Schema.optionalKey(Schema.Array(GoogleAlbum)),
  nextPageToken: Text,
});
// https://developers.google.com/photos/library/reference/rest/v1/mediaItems/list and /search
export const ItemPage = Schema.Struct({
  mediaItems: Schema.optionalKey(Schema.Array(GoogleItem)),
  nextPageToken: Text,
});
