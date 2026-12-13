// Albums this app made: one request each through the google-photos-library service.
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";

import {
  addAlbumItems,
  addEnrichment,
  createAlbum,
  getAlbum,
  listAlbums,
  removeAlbumItems,
  updateAlbum,
} from "./album-contracts.ts";
import type { Enrichment } from "./album-contracts.ts";
import { albumOf, AlbumPage, GoogleAlbum } from "./library-shapes.ts";
import { note } from "./note.ts";
import { library } from "./service.ts";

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
  readonly after_item_id?: string | undefined;
  readonly at_start?: boolean | undefined;
}) => {
  if (input.after_item_id !== undefined) {
    return {
      position: "AFTER_MEDIA_ITEM",
      relativeMediaItemId: input.after_item_id,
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

export const updateAlbumLive = implement(
  updateAlbum,
  ({ account, cover_item_id, id, title }) =>
    note({ album: id }).pipe(
      Effect.andThen(
        library.send({
          account,
          body: {
            ...(title === undefined ? {} : { title }),
            ...(cover_item_id === undefined
              ? {}
              : { coverPhotoMediaItemId: cover_item_id }),
          },
          method: "PATCH",
          ...albumPath(id),
          // Only what was given, so nothing else is cleared.
          query: {
            updateMask: [
              ...(title === undefined ? [] : ["title"]),
              ...(cover_item_id === undefined ? [] : ["coverPhotoMediaItemId"]),
            ].join(","),
          },
        })
      ),
      Album,
      Effect.map(albumOf)
    )
);

export const addEnrichmentLive = implement(addEnrichment, (input) =>
  note({ album: input.id, enrichment: input.enrichment.kind }).pipe(
    Effect.andThen(
      library.send({
        account: input.account,
        body: {
          albumPosition: positionOf(input),
          newEnrichmentItem: enrichmentOf(input.enrichment),
        },
        method: "POST",
        params: albumPath(input.id).params,
        path: `${albumPath(input.id).path}:addEnrichment`,
      })
    ),
    library.as(Added),
    Effect.map((added) => ({ enrichment_id: added.enrichmentItem.id }))
  )
);

const batch =
  (verb: "batchAddMediaItems" | "batchRemoveMediaItems") =>
  (input: {
    readonly account?: string | undefined;
    readonly id: string;
    readonly item_ids: readonly string[];
  }) =>
    note({ album: input.id, count: input.item_ids.length }).pipe(
      Effect.andThen(
        library.send({
          account: input.account,
          body: { mediaItemIds: input.item_ids },
          method: "POST",
          params: { ...albumPath(input.id).params, verb },
          path: `${albumPath(input.id).path}:{verb}`,
        })
      ),
      Effect.as(input.item_ids.length)
    );

export const addAlbumItemsLive = implement(addAlbumItems, (input) =>
  batch("batchAddMediaItems")(input).pipe(Effect.map((added) => ({ added })))
);

export const removeAlbumItemsLive = implement(removeAlbumItems, (input) =>
  batch("batchRemoveMediaItems")(input).pipe(
    Effect.map((removed) => ({ removed }))
  )
);
