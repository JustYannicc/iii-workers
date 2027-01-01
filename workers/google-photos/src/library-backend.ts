// google-photos as a library behind the `photos` layer: the backend contract (photos/backend),
// implemented over Google's Library API through the google-photos-library service. Callers use
// photos::*; these are marked internal so they never show as a second door.
//
// What Google allows decides what each answers. Since 31 March 2025 the Library API sees only
// what this app added (https://developers.google.com/photos/support/updates), so a list says so in
// `partial`; searching by words is not in the API and answers NotOffered with its route.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { CONTRACT } from "photos/backend";
import { fromLayer } from "photos/layer-only";
import { shown } from "photos/picture";
import {
  BackendFailed,
  LibraryRefused,
  NotAsApproved,
  NotOffered,
  PICTURE_SIDE,
} from "photos/shapes";

import { asApproved } from "./albums.ts";
import { libraryAddToAlbum, libraryRemoveFromAlbum } from "./contracts.ts";
import { addItem } from "./library-add.ts";
import { contracts } from "./library-contracts.ts";
import { asLibrary } from "./library-failures.ts";
import { filtersOf } from "./library-items.ts";
import {
  albumOf,
  AlbumPage,
  GoogleAlbum,
  GoogleItem,
  itemOf,
  ItemPage,
} from "./library-shapes.ts";
import { mediaFile } from "./media-download.ts";
import { WEB_SESSION } from "./planned.ts";
import { library } from "./service.ts";

/** The route to the rest of a person's library: the web, or their own Takeout archives. */
export const WHOLE_LIBRARY = `${WEB_SESSION}; or the person's scheduled Google Takeout export in Drive (google-photos::exports::list)`;

const PARTIAL = {
  reason:
    "Google's Library API shows only what this app added (Google's change of 31 March 2025); the rest of the library is left out",
  route: WHOLE_LIBRARY,
};

const photoOf = (item: typeof GoogleItem.Type) => {
  const own = itemOf(item);
  return {
    description: own.description,
    filename: own.filename,
    // The layer's sizes are positive; Google can answer 0 for a video it is still processing.
    height: own.height !== null && own.height > 0 ? own.height : null,
    id: own.id,
    link: own.link,
    mime_type: own.mime_type,
    taken_at: own.created_at,
    type: own.type,
    width: own.width !== null && own.width > 0 ? own.width : null,
  };
};

const backendAlbumOf = (album: typeof GoogleAlbum.Type) => {
  const own = albumOf(album);
  return {
    id: own.id,
    item_count: own.item_count,
    link: own.link,
    title: own.title,
  };
};

const photoPage = (answer: typeof ItemPage.Type) => ({
  next_cursor: answer.nextPageToken ?? null,
  partial: PARTIAL,
  photos: (answer.mediaItems ?? []).map(photoOf),
});

// The contract's cursor: printable ASCII without space, quote or backslash, up to 2048.
const CURSOR = /^[\u0021\u0023-\u005B\u005D-\u007E]{1,2048}$/u;

/** A page whose next cursor the contract can carry, or BackendFailed when Google's cannot be. */
const fitting = <A extends { readonly next_cursor: string | null }>(page: A) =>
  page.next_cursor === null || CURSOR.test(page.next_cursor)
    ? Effect.succeed(page)
    : Effect.fail(
        new BackendFailed({
          code: "unusable_cursor",
          reason:
            "Google's next page token does not fit the photos backend contract's cursor (up to 2048 printable ASCII characters without space, quote or backslash)",
        })
      );

/** Google's paging fields in a list's or a search's request. */
interface GooglePaging {
  pageSize?: number;
  pageToken?: string;
}

/** Google's paging fields, each only when given. */
const paging = (limit: number | undefined, cursor: string | undefined) => {
  const fields: GooglePaging = {};
  if (limit !== undefined) {
    fields.pageSize = limit;
  }
  if (cursor !== undefined) {
    fields.pageToken = cursor;
  }
  return fields;
};

const note = (fields: Readonly<Record<string, string | number>>) =>
  Effect.gen(function* noted() {
    const log = yield* EvlogLogger;
    log.set({ "google-photos": { library: fields } });
  });

export const addLive = implement(contracts.add, (input) =>
  note({ add: "photo" }).pipe(
    Effect.andThen(addItem(input)),
    Effect.map(photoOf)
  )
);

export const getLive = implement(contracts.get, ({ account, id }) =>
  note({ photo: id }).pipe(
    Effect.andThen(
      library.send({
        account,
        method: "GET",
        params: { id },
        path: `/v1/mediaItems/{id}`,
      })
    ),
    library.as(GoogleItem),
    Effect.map(photoOf),
    asLibrary("photo", { id })
  )
);

export const viewLive = implement(contracts.view, ({ account, id }) =>
  Effect.gen(function* viewed() {
    yield* note({ photo: id });
    const asked = {
      height: PICTURE_SIDE,
      id,
      source: "library",
      type: "PHOTO",
      width: PICTURE_SIDE,
    } as const;
    const file = yield* mediaFile(
      account === undefined ? asked : { ...asked, account }
    ).pipe(
      Effect.catchTag("MediaUnavailable", () =>
        Effect.succeed(
          new LibraryRefused({
            reason: "only a photo can be shown, and this is a video",
          })
        )
      ),
      asLibrary("photo", { id })
    );
    return file instanceof LibraryRefused
      ? yield* file
      : yield* shown(file.body);
  })
);

export const listLive = implement(contracts.list, (input) =>
  note(input.album_id === undefined ? {} : { album: input.album_id }).pipe(
    Effect.andThen(
      input.album_id === undefined
        ? library.send({
            account: input.account,
            method: "GET",
            path: "/v1/mediaItems",
            query: { pageSize: input.limit, pageToken: input.cursor },
          })
        : library.send({
            account: input.account,
            body: {
              albumId: input.album_id,
              ...paging(input.limit, input.cursor),
            },
            method: "POST",
            path: "/v1/mediaItems:search",
            reads: true,
          })
    ),
    library.as(ItemPage),
    Effect.map(photoPage),
    Effect.tap(({ photos }) => note({ count: photos.length })),
    // Google answers 404 for an album it does not have and 400 for an id that is not one, but a
    // 400 with a page token can be the token: then it is not the album that is missing.
    asLibrary("album", {
      id: input.album_id,
      missing: input.cursor === undefined ? [404, 400] : [404],
    }),
    Effect.flatMap(fitting)
  )
);

/** The search terms the Library's filters take. */
interface FilterTerms {
  from?: string;
  to?: string;
  type?: "PHOTO" | "VIDEO";
}

/** The layer's search terms as the Library's filters take them, each only when given. */
const filterInputOf = (input: {
  readonly from?: string | undefined;
  readonly to?: string | undefined;
  readonly type?: "PHOTO" | "VIDEO" | undefined;
}) => {
  const terms: FilterTerms = {};
  if (input.from !== undefined) {
    terms.from = input.from;
  }
  if (input.to !== undefined) {
    terms.to = input.to;
  }
  if (input.type !== undefined) {
    terms.type = input.type;
  }
  return terms;
};

export const searchLive = implement(contracts.search, (input) => {
  if (input.text !== undefined) {
    return note({ search: "words, refused" }).pipe(
      Effect.andThen(
        Effect.fail(
          new NotOffered({
            capability: "searching Google Photos by words",
            route: WEB_SESSION,
            why: "not_in_api",
          })
        )
      )
    );
  }
  return library
    .send({
      account: input.account,
      body: {
        ...filtersOf(filterInputOf(input)),
        ...paging(input.limit, input.cursor),
      },
      method: "POST",
      path: "/v1/mediaItems:search",
      reads: true,
    })
    .pipe(
      library.as(ItemPage),
      Effect.map(photoPage),
      Effect.tap(({ photos }) => note({ count: photos.length })),
      asLibrary("photo"),
      Effect.flatMap(fitting)
    );
});

export const listAlbumsLive = implement(contracts.listAlbums, (input) =>
  library
    .send({
      account: input.account,
      method: "GET",
      path: "/v1/albums",
      // Google answers at most 50 albums a page.
      query: {
        pageSize:
          input.limit === undefined ? undefined : Math.min(input.limit, 50),
        pageToken: input.cursor,
      },
    })
    .pipe(
      library.as(AlbumPage),
      Effect.tap((answer) => note({ count: answer.albums?.length ?? 0 })),
      Effect.map((answer) => ({
        albums: (answer.albums ?? []).map(backendAlbumOf),
        next_cursor: answer.nextPageToken ?? null,
        partial: {
          reason:
            "Google's Library API shows only the albums this app made (Google's change of 31 March 2025)",
          route: WHOLE_LIBRARY,
        },
      })),
      asLibrary("album"),
      Effect.flatMap(fitting)
    )
);

export const createAlbumLive = implement(
  contracts.createAlbum,
  ({ account, title }) =>
    // The title is the person's words and stays off the wide event; that a create was asked is on
    // it before the call, so an OutcomeUnknown still shows what was tried.
    note({ create: "album" }).pipe(
      Effect.andThen(
        library.send({
          account,
          body: { album: { title } },
          method: "POST",
          path: "/v1/albums",
        })
      ),
      library.as(GoogleAlbum),
      Effect.map(backendAlbumOf),
      Effect.tap((album) => note({ album: album.id })),
      asLibrary("album", { write: true })
    )
);

const members = (
  verb: "batchAddMediaItems" | "batchRemoveMediaItems",
  input: typeof libraryAddToAlbum.input.Type
) =>
  Effect.gen(function* changing() {
    yield* note({ album: input.album_id, count: input.photos.length });
    const changed = yield* asApproved(
      {
        account: input.account,
        album_title: input.album_title,
        id: input.album_id,
      },
      input.photos
    ).pipe(
      Effect.catchTag("NotAsApproved", ({ id, what }) =>
        Effect.succeed(
          new NotAsApproved({ id, what: what === "item" ? "photo" : what })
        )
      ),
      // A 404 here may be the album or any photo.
      asLibrary("album")
    );
    if (changed !== undefined) {
      return yield* changed;
    }
    yield* library
      .send({
        account: input.account,
        body: { mediaItemIds: input.photos.map(({ id }) => id) },
        method: "POST",
        params: { album_id: input.album_id, verb },
        path: `/v1/albums/{album_id}:{verb}`,
      })
      .pipe(asLibrary("album", { write: true }));
    return { count: input.photos.length };
  });

export const addToAlbumLive = implement(libraryAddToAlbum, (input) =>
  Effect.gen(function* adding() {
    yield* fromLayer();
    return yield* members("batchAddMediaItems", input);
  })
);
export const removeFromAlbumLive = implement(libraryRemoveFromAlbum, (input) =>
  Effect.gen(function* removing() {
    yield* fromLayer();
    return yield* members("batchRemoveMediaItems", input);
  })
);

export const versionLive = implement(contracts.version, () =>
  Effect.succeed(CONTRACT)
);

/** Every backend function, served beside google-photos' own. */
export const libraryBackend = [
  versionLive,
  addLive,
  getLive,
  viewLive,
  listLive,
  searchLive,
  listAlbumsLive,
  createAlbumLive,
  addToAlbumLive,
  removeFromAlbumLive,
] as const;
