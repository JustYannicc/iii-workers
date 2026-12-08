/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Albums this app made in a person's Google Photos, through the Library API (service
// google-photos-library). Google lets an app see and change only the albums it made itself.
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect";
import { Id } from "signalbox-connect/service";

import {
  Album,
  AlbumId,
  libraryAccount as account,
  LibraryFailure as Failure,
  NextPage,
  PageToken,
} from "./library-shapes.ts";

const ItemIds = Schema.Array(Id)
  .check(
    Schema.isMinLength(1),
    Schema.isMaxLength(50),
    // Google refuses a list that names an item twice.
    Schema.makeFilter(
      (ids: readonly string[]) => new Set(ids).size === ids.length,
      { expected: "each item once" }
    )
  )
  .annotate({
    description:
      "Up to 50 media items this app uploaded, by the ids google-photos::library-items answers.",
  });

const Place = Schema.Struct({
  latitude: Schema.optionalKey(
    Schema.Finite.check(Schema.isBetween({ maximum: 90, minimum: -90 }))
  ),
  longitude: Schema.optionalKey(
    Schema.Finite.check(Schema.isBetween({ maximum: 180, minimum: -180 }))
  ),
  name: Schema.String.annotate({
    description: "The name shown, such as Lisbon.",
  }),
}).check(
  Schema.makeFilter(
    (place: { readonly latitude?: number; readonly longitude?: number }) =>
      (place.latitude === undefined) === (place.longitude === undefined),
    { expected: "both latitude and longitude, or neither" }
  )
);

/** What an enrichment says: a line of text, a place, or a journey from one place to another. */
export const Enrichment = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("text"), text: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("location"), place: Place }),
  Schema.Struct({ from: Place, kind: Schema.Literal("map"), to: Place }),
]);
export type Enrichment = typeof Enrichment.Type;

export const createAlbum = defineFunction({
  ...writes,
  description:
    "Makes an album in a person's Google Photos, owned by this app, for items it uploads and for enrichments.",
  error: Failure,
  id: "google-photos::albums::create",
  input: Schema.Struct({
    account,
    title: Schema.String.check(Schema.isMaxLength(500)),
  }),
  output: Album,
});

export const getAlbum = defineFunction({
  ...reads,
  description: "Reads one album this app made: its title, size and cover.",
  error: Failure,
  id: "google-photos::albums::get",
  input: Schema.Struct({ account, id: AlbumId }),
  output: Album,
});

export const listAlbums = defineFunction({
  ...reads,
  description:
    "Lists the albums this app made in a person's Google Photos. Albums the person made are out of reach since Google's 2025 change.",
  error: Failure,
  id: "google-photos::albums::list",
  input: Schema.Struct({
    account,
    limit: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ maximum: 50, minimum: 1 })).annotate({
        description: "Most albums to return, up to 50; 20 unless given.",
      })
    ),
    page_token: PageToken,
  }),
  output: Schema.Struct({
    albums: Schema.Array(Album),
    next_page_token: NextPage,
  }),
});

export const updateAlbum = defineFunction({
  ...writes,
  description:
    "Renames an album this app made, or sets its cover to one of its items. Only what is given changes.",
  error: Failure,
  id: "google-photos::albums::update",
  input: Schema.Struct({
    account,
    cover_item_id: Schema.optionalKey(Id),
    id: AlbumId,
    title: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(500))),
  }).check(
    Schema.makeFilter(
      (input: { readonly title?: string; readonly cover_item_id?: string }) =>
        input.title !== undefined || input.cover_item_id !== undefined,
      {
        description: "A title or a cover_item_id to change, or both.",
        expected: "a title or a cover_item_id to change",
      }
    )
  ),
  output: Album,
});

export const addEnrichment = defineFunction({
  ...writes,
  description:
    "Adds a line of text, a place or a map of a journey to an album this app made, at the start, the end, or after an item or enrichment.",
  error: Failure,
  id: "google-photos::albums::add-enrichment",
  input: Schema.Struct({
    account,
    after_enrichment_id: Schema.optionalKey(
      Id.annotate({ description: "Put it after this enrichment." })
    ),
    after_item_id: Schema.optionalKey(
      Id.annotate({ description: "Put it after this media item." })
    ),
    enrichment: Enrichment,
    id: AlbumId,
    at_start: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "Put it first; the end of the album unless given.",
      })
    ),
  }).check(
    Schema.makeFilter(
      (input: {
        readonly after_enrichment_id?: string;
        readonly after_item_id?: string;
        readonly at_start?: boolean;
      }) =>
        [
          input.after_enrichment_id !== undefined,
          input.after_item_id !== undefined,
          input.at_start === true,
        ].filter(Boolean).length <= 1,
      {
        expected: "at most one of after_item_id, after_enrichment_id, at_start",
      }
    )
  ),
  output: Schema.Struct({ enrichment_id: Schema.String }),
});

export const addAlbumItems = defineFunction({
  ...writes,
  description:
    "Adds media items this app uploaded to an album this app made. A person's own photos cannot be added: Google allows only the app's own.",
  error: Failure,
  id: "google-photos::albums::add-items",
  input: Schema.Struct({ account, id: AlbumId, item_ids: ItemIds }),
  output: Schema.Struct({ added: Schema.Int }),
});

export const removeAlbumItems = defineFunction({
  ...writes,
  description:
    "Takes media items out of an album this app made. The items stay in the person's library.",
  error: Failure,
  id: "google-photos::albums::remove-items",
  input: Schema.Struct({ account, id: AlbumId, item_ids: ItemIds }),
  output: Schema.Struct({ removed: Schema.Int }),
});
