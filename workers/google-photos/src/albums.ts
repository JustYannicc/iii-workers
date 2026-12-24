// Albums this app made: one request each through the google-photos-library service.
import { given } from "connect/service";
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import {
  addAlbumItems,
  addition,
  albumChange,
  newEnrichment,
  removal,
  addEnrichment,
  createAlbum,
  describeAddAlbumItems,
  describeAddEnrichment,
  describeRemoveAlbumItems,
  describeUpdateAlbum,
  getAlbum,
  listAlbums,
  removeAlbumItems,
  updateAlbum,
} from "./album-contracts.ts";
import type { Enrichment } from "./album-contracts.ts";
import { isItem } from "./library-items.ts";
import {
  albumOf,
  AlbumPage,
  GoogleAlbum,
  NotAsApproved,
} from "./library-shapes.ts";
import { note } from "./note.ts";
import { library } from "./service.ts";
import { settings } from "./settings.ts";

const albumPath = (id: string) => ({
  params: { album: id },
  path: `/v1/albums/{album}`,
});
const Album = library.as(GoogleAlbum);

// https://developers.google.com/photos/library/reference/rest/v1/albums/addEnrichment
const Added = Schema.Struct({
  enrichmentItem: Schema.Struct({ id: Schema.String }),
});

type Place = Extract<Enrichment, { kind: "location" }>["place"];

// Google's Location: a name and, when given, where it is.
const locationOf = (place: Place) => ({
  locationName: place.name,
  ...(place.latitude === undefined || place.longitude === undefined
    ? {}
    : { latlng: { latitude: place.latitude, longitude: place.longitude } }),
});

const enrichmentOf = (enrichment: Enrichment) => {
  switch (enrichment.kind) {
    case "text": {
      return { textEnrichment: { text: enrichment.text } };
    }
    case "location": {
      return { locationEnrichment: { location: locationOf(enrichment.place) } };
    }
    case "map": {
      return {
        mapEnrichment: {
          destination: locationOf(enrichment.to),
          origin: locationOf(enrichment.from),
        },
      };
    }
    default: {
      return enrichment satisfies never;
    }
  }
};

const positionOf = (input: {
  readonly after_enrichment_id?: string | undefined;
  readonly after_item?: { readonly id: string } | undefined;
  readonly at_start?: boolean | undefined;
}) => {
  if (input.after_item !== undefined) {
    return {
      position: "AFTER_MEDIA_ITEM",
      relativeMediaItemId: input.after_item.id,
    };
  }
  if (input.after_enrichment_id !== undefined) {
    return {
      position: "AFTER_ENRICHMENT_ITEM",
      relativeEnrichmentItemId: input.after_enrichment_id,
    };
  }
  return {
    position: input.at_start === true ? "FIRST_IN_ALBUM" : "LAST_IN_ALBUM",
  };
};

export const createAlbumLive = implement(createAlbum, ({ account, title }) =>
  library
    .send({
      account,
      body: { album: { title } },
      method: "POST",
      path: "/v1/albums",
    })
    .pipe(
      Album,
      Effect.map(albumOf),
      Effect.tap((album) => note({ album: album.id }))
    )
);

export const getAlbumLive = implement(getAlbum, ({ account, id }) =>
  note({ album: id }).pipe(
    Effect.andThen(library.send({ account, method: "GET", ...albumPath(id) })),
    Album,
    Effect.map(albumOf)
  )
);

export const listAlbumsLive = implement(listAlbums, (input) =>
  library
    .send({
      account: input.account,
      method: "GET",
      path: "/v1/albums",
      query: { pageSize: input.limit, pageToken: input.page_token },
    })
    .pipe(
      library.as(AlbumPage),
      Effect.map((page) => ({
        albums: (page.albums ?? []).map(albumOf),
        next_page_token: page.nextPageToken ?? null,
      })),
      Effect.tap(({ albums }) => note({ count: albums.length }))
    )
);

/** Fails with NotAsApproved unless the album and each item are called what the person read. */
export const asApproved = (
  input: {
    readonly account?: string | undefined;
    readonly album_title: string;
    readonly id: string;
  },
  items: readonly { readonly filename: string; readonly id: string }[]
) =>
  Effect.gen(function* checking() {
    const { batchConcurrency } = yield* settings.get;
    const album = yield* library
      .send({ account: input.account, method: "GET", ...albumPath(input.id) })
      .pipe(Album);
    if ((album.title ?? "") !== input.album_title) {
      return yield* new NotAsApproved({ id: input.id, what: "album" });
    }
    yield* Effect.forEach(items, (item) => isItem(input.account, item), {
      concurrency: batchConcurrency,
      discard: true,
    });
  });

export const updateAlbumLive = implement(updateAlbum, (input) =>
  Effect.gen(function* updating() {
    yield* requirePersonApproval(updateAlbum);
    const { account, cover, id, title } = input;
    yield* note({ album: id });
    yield* asApproved(input, cover === undefined ? [] : [cover]);
    const album = yield* library
      .send({
        account,
        body: given({ coverPhotoMediaItemId: cover?.id, title }),
        method: "PATCH",
        ...albumPath(id),
        // Only what was given, so nothing else is cleared.
        query: {
          updateMask: [
            ...(title === undefined ? [] : ["title"]),
            ...(cover === undefined ? [] : ["coverPhotoMediaItemId"]),
          ].join(","),
        },
      })
      .pipe(Album);
    return albumOf(album);
  })
);

export const addEnrichmentLive = implement(addEnrichment, (input) =>
  Effect.gen(function* enriching() {
    yield* requirePersonApproval(addEnrichment);
    yield* note({ album: input.id, enrichment: input.enrichment.kind });
    yield* asApproved(
      input,
      input.after_item === undefined ? [] : [input.after_item]
    );
    const added = yield* library
      .send({
        account: input.account,
        body: {
          albumPosition: positionOf(input),
          newEnrichmentItem: enrichmentOf(input.enrichment),
        },
        method: "POST",
        params: albumPath(input.id).params,
        path: `${albumPath(input.id).path}:addEnrichment`,
      })
      .pipe(library.as(Added));
    return { enrichment_id: added.enrichmentItem.id };
  })
);

const batch = (
  verb: "batchAddMediaItems" | "batchRemoveMediaItems",
  input: typeof addAlbumItems.input.Type
) =>
  Effect.gen(function* batching() {
    yield* note({ album: input.id, count: input.items.length });
    yield* asApproved(input, input.items);
    yield* library.send({
      account: input.account,
      body: { mediaItemIds: input.items.map(({ id }) => id) },
      method: "POST",
      params: { ...albumPath(input.id).params, verb },
      path: `${albumPath(input.id).path}:{verb}`,
    });
    return input.items.length;
  });

export const addAlbumItemsLive = implement(addAlbumItems, (input) =>
  Effect.gen(function* adding() {
    yield* requirePersonApproval(addAlbumItems);
    return { added: yield* batch("batchAddMediaItems", input) };
  })
);

export const removeAlbumItemsLive = implement(removeAlbumItems, (input) =>
  Effect.gen(function* removing() {
    yield* requirePersonApproval(removeAlbumItems);
    return { removed: yield* batch("batchRemoveMediaItems", input) };
  })
);

export const albumLines = [
  implementDescription(describeUpdateAlbum, albumChange.line),
  implementDescription(describeAddEnrichment, newEnrichment.line),
  implementDescription(describeAddAlbumItems, addition.line),
  implementDescription(describeRemoveAlbumItems, removal.line),
] as const;
