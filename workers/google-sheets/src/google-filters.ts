import { given } from "connect/service";
// Data filters and developer metadata between this worker's fields and Google's: a filter is
// sent in Google's camelCase, and metadata comes back in it.
import { Schema } from "effect";

import type { DeveloperMetadata } from "./contracts/metadata.ts";
import type {
  DataFilter,
  GridRange,
  MetadataLookup,
} from "./contracts/shared.ts";

type Lookup = typeof MetadataLookup.Type;

const dimensionRangeOf = (range: {
  readonly sheet_id: number;
  readonly dimension: "ROWS" | "COLUMNS";
  readonly start_index: number;
  readonly end_index: number;
}) => ({
  dimension: range.dimension,
  endIndex: range.end_index,
  sheetId: range.sheet_id,
  startIndex: range.start_index,
});

// Exactly one of the three is given; the contract checks it.
const locationOf = (location: NonNullable<Lookup["location"]>) => {
  if (location.dimension_range !== undefined) {
    return { dimensionRange: dimensionRangeOf(location.dimension_range) };
  }
  return location.sheet_id === undefined
    ? { spreadsheet: true }
    : { sheetId: location.sheet_id };
};

const lookupOf = (lookup: Lookup) =>
  given({
    locationMatchingStrategy: lookup.location_matching_strategy,
    locationType: lookup.location_type,
    metadataId: lookup.metadata_id,
    metadataKey: lookup.metadata_key,
    metadataLocation:
      lookup.location === undefined ? undefined : locationOf(lookup.location),
    metadataValue: lookup.metadata_value,
    visibility: lookup.visibility,
  });

/** Rows and columns by number, as Google takes them. */
export const gridOf = (range: typeof GridRange.Type) =>
  given({
    endColumnIndex: range.end_column_index,
    endRowIndex: range.end_row_index,
    sheetId: range.sheet_id,
    startColumnIndex: range.start_column_index,
    startRowIndex: range.start_row_index,
  });

/**
 * A DataFilter as Google takes it.
 * https://developers.google.com/workspace/sheets/api/reference/rest/v4/DataFilter
 */
export const filterOf = (filter: DataFilter) => {
  if ("a1_range" in filter) {
    return { a1Range: filter.a1_range };
  }
  if ("grid_range" in filter) {
    return { gridRange: gridOf(filter.grid_range) };
  }
  return {
    developerMetadataLookup: lookupOf(filter.developer_metadata_lookup),
  };
};

const Count = Schema.optionalKey(Schema.Int);

// https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets.developerMetadata#DeveloperMetadata
export const GoogleMetadata = Schema.Struct({
  location: Schema.optionalKey(
    Schema.Struct({
      dimensionRange: Schema.optionalKey(
        Schema.Struct({
          dimension: Schema.Literals(["ROWS", "COLUMNS"]),
          endIndex: Count,
          sheetId: Count,
          startIndex: Count,
        })
      ),
      locationType: Schema.optionalKey(
        Schema.Literals(["ROW", "COLUMN", "SHEET", "SPREADSHEET"])
      ),
      sheetId: Count,
      spreadsheet: Schema.optionalKey(Schema.Boolean),
    })
  ),
  metadataId: Schema.Int,
  metadataKey: Schema.String,
  metadataValue: Schema.optionalKey(Schema.String),
  visibility: Schema.Literals(["DOCUMENT", "PROJECT"]),
});

// https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets.developerMetadata/search#response-body
export const MatchedMetadata = Schema.Struct({
  matchedDeveloperMetadata: Schema.optionalKey(
    Schema.Array(Schema.Struct({ developerMetadata: GoogleMetadata }))
  ),
});

export const metadataOf = (
  metadata: typeof GoogleMetadata.Type
): DeveloperMetadata => {
  const location = metadata.location ?? {};
  const range = location.dimensionRange;
  return {
    id: metadata.metadataId,
    key: metadata.metadataKey,
    location: {
      dimension_range:
        range === undefined
          ? null
          : {
              dimension: range.dimension,
              end_index: range.endIndex ?? 0,
              sheet_id: range.sheetId ?? 0,
              start_index: range.startIndex ?? 0,
            },
      // A sheet location of the first tab is sheetId 0, which Google leaves out.
      sheet_id:
        location.locationType === "SHEET" ? (location.sheetId ?? 0) : null,
      spreadsheet: location.spreadsheet ?? false,
      type: location.locationType ?? "SPREADSHEET",
    },
    value: metadata.metadataValue ?? null,
    visibility: metadata.visibility,
  };
};
