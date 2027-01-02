/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Albums this app made in a person's Google Photos, through the Library API (service
// google-photos-library). Google lets an app see and change only the albums it made itself.
import { Id } from "connect/service";
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";
import {
  describeContract,
  describeId,
  NeedsPersonApproval,
} from "person-approval/contract";
import { takesOnly, asked } from "person-approval/line";

import {
  addEnrichmentLine,
  addItemsLine,
  removeItemsLine,
  updateAlbumLine,
} from "./change-lines.ts";
import {
  Album,
  AlbumId,
  libraryAccount as account,
  LibraryFailure as Failure,
  NextPage,
  PageToken,
  NotAsApproved,
  theItem,
} from "./library-shapes.ts";

const Items = Schema.Array(theItem)
  .check(
    Schema.isMinLength(1),
    Schema.isMaxLength(50),
    // Google refuses a list that names an item twice.
    Schema.makeFilter(
      (items: readonly { readonly id: string }[]) =>
        new Set(items.map(({ id }) => id)).size === items.length,
      { expected: "each item once" }
    )
  )
  .annotate({
    description:
      "Up to 50 media items this app uploaded, by the ids and file names google-photos::library-items answers.",
  });

/**
 * What an album change says of the album, so the person reads which it is. Google does not tell an
 * app whether an album is shared, so every change asks first.
 */
const theAlbum = {
  account,
  album_title: Schema.String.annotate({
    description:
      "The album's title now, from google-photos::albums::get; empty when it has none.",
  }),
  id: AlbumId,
};
const asks = (id: string) => ({
  ...writes,
  approvalDescribe: describeId({ id }),
  error: Schema.Union([...Failure.members, NeedsPersonApproval, NotAsApproved]),
  id,
  onBehalf: "sends" as const,
});
const ASKS =
  "Google does not say whether the album is shared, so it runs only on the person's approval of exactly this call (NeedsPersonApproval otherwise), and does nothing when the album or an item is called otherwise now (NotAsApproved).";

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
  title: "Create an album",
  ...writes,
  description:
    "Makes an album in a person's Google Photos, owned by this app, for items it uploads and for enrichments.",
  error: Failure,
  id: "google-photos::albums::create",
  onBehalf: "nobody_else",
  input: takesOnly(
    Schema.Struct({
      account,
      title: Schema.String.check(Schema.isMaxLength(500)),
    })
  ),
  output: Album,
});

export const getAlbum = defineFunction({
  title: "Show an album",
  ...reads,
  description: "Reads one album this app made: its title, size and cover.",
  error: Failure,
  id: "google-photos::albums::get",
  input: Schema.Struct({ account, id: AlbumId }),
  output: Album,
});

export const listAlbums = defineFunction({
  title: "List albums made here",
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

/** The input of updateAlbum, and the line the person reads. */
export const albumChange = asked(
  Schema.Struct({
    ...theAlbum,
    cover: Schema.optionalKey(
      theItem.annotate({ description: "The item to make its cover." })
    ),
    title: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(500))),
  }),
  updateAlbumLine
);

export const updateAlbum = defineFunction({
  title: "Change an album",
  ...asks("google-photos::albums::update"),
  description: `Renames an album this app made, or sets its cover to one of its items. Only what is given changes. ${ASKS}`,
  input: albumChange.input.check(
    Schema.makeFilter(
      (input: { readonly cover?: unknown; readonly title?: string }) =>
        input.title !== undefined || input.cover !== undefined,
      {
        description: "A title or a cover to change, or both.",
        expected: "a title or a cover to change",
      }
    )
  ),
  output: Album,
});

/** The input of addEnrichment, and the line the person reads. */
export const newEnrichment = asked(
  Schema.Struct({
    ...theAlbum,
    after_enrichment_id: Schema.optionalKey(
      Id.annotate({ description: "Put it after this enrichment." })
    ),
    after_item: Schema.optionalKey(
      theItem.annotate({ description: "Put it after this media item." })
    ),
    enrichment: Enrichment,
    at_start: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "Put it first; the end of the album unless given.",
      })
    ),
  }),
  addEnrichmentLine
);

export const addEnrichment = defineFunction({
  title: "Add a text or place to an album",
  ...asks("google-photos::albums::add-enrichment"),
  description: `Adds a line of text, a place or a map of a journey to an album this app made, at the start, the end, or after an item or enrichment. This worker cannot take it out again. ${ASKS}`,
  input: newEnrichment.input.check(
    Schema.makeFilter(
      (input: {
        readonly after_enrichment_id?: string;
        readonly after_item?: unknown;
        readonly at_start?: boolean;
      }) =>
        [
          input.after_enrichment_id !== undefined,
          input.after_item !== undefined,
          input.at_start === true,
        ].filter(Boolean).length <= 1,
      {
        expected: "at most one of after_item, after_enrichment_id, at_start",
      }
    )
  ),
  output: Schema.Struct({ enrichment_id: Schema.String }),
});

/** The input of addAlbumItems, and the line the person reads. */
export const addition = asked(
  Schema.Struct({ ...theAlbum, items: Items }),
  addItemsLine
);

export const addAlbumItems = defineFunction({
  title: "Add photos to an album",
  ...asks("google-photos::albums::add-items"),
  description: `Adds media items this app uploaded to an album this app made. A person's own photos cannot be added: Google allows only the app's own. ${ASKS}`,
  input: addition.input,
  output: Schema.Struct({ added: Schema.Int }),
});

/** The input of removeAlbumItems, and the line the person reads. */
export const removal = asked(
  Schema.Struct({ ...theAlbum, items: Items }),
  removeItemsLine
);

export const removeAlbumItems = defineFunction({
  title: "Take photos out of an album",
  ...asks("google-photos::albums::remove-items"),
  description: `Takes media items out of an album this app made. The items stay in the person's library. ${ASKS}`,
  input: removal.input,
  output: Schema.Struct({ removed: Schema.Int }),
});

export const describeUpdateAlbum = describeContract({
  ...updateAlbum,
  input: albumChange.described,
});
export const describeAddEnrichment = describeContract({
  ...addEnrichment,
  input: newEnrichment.described,
});
export const describeAddAlbumItems = describeContract({
  ...addAlbumItems,
  input: addition.described,
});
export const describeRemoveAlbumItems = describeContract({
  ...removeAlbumItems,
  input: removal.described,
});
