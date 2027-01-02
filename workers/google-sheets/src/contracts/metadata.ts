/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Developer metadata: keys and values an app attaches to a spreadsheet, a tab, a row or a
// column, which stay with them as rows and columns move. Made, changed and deleted with
// google-sheets::spreadsheets::batch-update (createDeveloperMetadata and the rest).
import { Schema } from "effect";
import { reads } from "google-suite";
import { defineFunction } from "iii-effect/contract";
import { takesOnly } from "person-approval/line";

import {
  account,
  DataFilters,
  DimensionRange,
  Failure,
  Int32Id,
  MetadataLocationType,
  MetadataVisibility,
  spreadsheet_id,
} from "./shared.ts";

export const DeveloperMetadata = Schema.Struct({
  id: Schema.Int,
  key: Schema.String,
  location: Schema.Struct({
    dimension_range: Schema.NullOr(DimensionRange),
    sheet_id: Schema.NullOr(Schema.Int),
    spreadsheet: Schema.Boolean,
    type: MetadataLocationType,
  }),
  value: Schema.NullOr(Schema.String),
  visibility: MetadataVisibility.annotate({
    description:
      "DOCUMENT: any app that can open the spreadsheet sees it. PROJECT: only the Google Cloud project that made it.",
  }),
});
export type DeveloperMetadata = typeof DeveloperMetadata.Type;

export const getDeveloperMetadata = defineFunction({
  title: "Show a hidden note for apps",
  ...reads,
  description: "Reads one developer metadata entry of a spreadsheet by its id.",
  error: Failure,
  id: "google-sheets::developer-metadata::get",
  input: Schema.Struct({
    account,
    metadata_id: Int32Id,
    spreadsheet_id,
  }),
  output: DeveloperMetadata,
});

export const searchDeveloperMetadata = defineFunction({
  title: "Search hidden notes for apps",
  ...reads,
  description:
    "Finds the developer metadata of a spreadsheet that any of the data filters matches: by key, value or id, or by where it is attached (a range finds metadata on the rows, columns and tabs it overlaps).",
  error: Failure,
  id: "google-sheets::developer-metadata::search",
  input: takesOnly(
    Schema.Struct({ account, data_filters: DataFilters, spreadsheet_id })
  ),
  output: Schema.Struct({ metadata: Schema.Array(DeveloperMetadata) }),
});
