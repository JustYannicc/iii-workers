/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What the functions share: the account and spreadsheet fields, ranges, cells, the options
// Google takes, and the shapes of a tab, a range's values, a write and a data filter.
import { Id } from "connect/service";
import { toolFailures } from "connect/tool-contract";
import { Schema } from "effect";
import { staysInside } from "google-suite/formulas";

import { service } from "../service.ts";

/** What any Sheets function can fail with. The first two say what a person has to do. */
export const { Failure, account } = service;
export const ReadFailure = Schema.Union([Failure, ...toolFailures]);

export const spreadsheet_id = Id.annotate({
  description:
    "The spreadsheet's id: the part after /d/ in its address, docs.google.com/spreadsheets/d/<id>/edit.",
});

/** The spreadsheet a change goes into. */
export const edited_spreadsheet_id = Id.annotate({
  description:
    "The spreadsheet's id: the part after /d/ in its address, docs.google.com/spreadsheets/d/<id>/edit. One published to the web shows the change there by itself, unless whoever published it turned that off.",
});

/** The spreadsheet by its title, which is read again before anything is changed. */
export const spreadsheet_title = Schema.NonEmptyString.annotate({
  description:
    "The spreadsheet's title as google-sheets::spreadsheets::get gives it, for the person approving the call. Another one is refused.",
});

/** A non-negative id Google keeps as a 32-bit integer, such as a sheet id or a metadata id. */
export const Int32Id = Schema.Int.check(
  Schema.isBetween({ maximum: 2_147_483_647, minimum: 0 })
);

export const sheet_id = Int32Id.annotate({
  description:
    "A tab's sheet id, as google-sheets::spreadsheets::get lists it (the first tab is often 0); not its title.",
});

/**
 * An A1 range, a tab's name or a named range. It goes into the request's path, encoded; a range
 * of only dots would read as a step up the path, so it is refused.
 */
export const Range = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(500),
  // Something besides dots.
  Schema.isPattern(/[^.]/u)
).annotate({
  description:
    "A1 notation such as Sheet1!A1:D20 or 'My tab'!B:B (quote a tab name with spaces, or one that reads as a cell, such as 'Q1'), a tab's name alone for all of it, or a named range.",
});

export const Ranges = Schema.Array(Range).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(100)
);

/** One cell's value: text, a number or a boolean. */
export const Cell = Schema.Union([
  Schema.String,
  Schema.Finite,
  Schema.Boolean,
]);

const Written = Schema.NullOr(Cell).annotate({
  description: 'A cell to write. null leaves the cell as it is; "" empties it.',
});

export const Rows = Schema.Array(Schema.Array(Cell));
export const WrittenRows = Schema.Array(Schema.Array(Written)).annotate({
  description:
    "Rows of cells, first row first, unless major_dimension says COLUMNS.",
});

export const major_dimension = Schema.optionalKey(
  Schema.Literals(["ROWS", "COLUMNS"]).annotate({
    description:
      "ROWS (unless given): each inner list is a row. COLUMNS: each is a column.",
  })
);
export const value_render_option = Schema.optionalKey(
  Schema.Literals(["FORMATTED_VALUE", "UNFORMATTED_VALUE", "FORMULA"]).annotate(
    {
      description:
        "FORMATTED_VALUE (unless given): as shown in the sheet, as text. UNFORMATTED_VALUE: numbers as numbers. FORMULA: the formulas, not their results.",
    }
  )
);
export const date_time_render_option = Schema.optionalKey(
  Schema.Literals(["SERIAL_NUMBER", "FORMATTED_STRING"]).annotate({
    description:
      "How dates read when value_render_option is not FORMATTED_VALUE: SERIAL_NUMBER (unless given) or FORMATTED_STRING.",
  })
);
export const value_input_option = Schema.optionalKey(
  Schema.Literals(["RAW", "USER_ENTERED"]).annotate({
    description:
      "RAW (unless given): stored as given, so =SUM(A1) stays text. USER_ENTERED: as if typed, so formulas run and 2026-12-08 becomes a date. A formula may use Google's own functions by their English names, except those that reach outside the spreadsheet, such as IMAGE and IMPORTXML: google-sheets::values::update-any-formula is for those.",
  })
);

type TypedRows = typeof WrittenRows.Type;
const isText = Schema.is(Schema.String);

/** The formulas among rows typed into cells that may reach outside the spreadsheet. */
export const reachingFormulas = (rows: TypedRows): readonly string[] =>
  rows
    .flatMap((row) => row.filter(isText))
    .filter((cell) => !staysInside(cell));

/** Refuses rows typed into cells when a formula among them may reach outside the spreadsheet. */
export const staysInSheet = Schema.makeFilter(
  (input: {
    readonly data?: readonly { readonly rows: TypedRows }[];
    readonly rows?: TypedRows;
    readonly value_input_option?: "RAW" | "USER_ENTERED";
  }) =>
    input.value_input_option !== "USER_ENTERED" ||
    [input.rows ?? [], ...(input.data ?? []).map(({ rows }) => rows)].every(
      (rows) => reachingFormulas(rows).length === 0
    ) ||
    "a formula uses a function that may reach outside the spreadsheet, or one that is not Google's by its English name, and nothing was written: use google-sheets::values::update-any-formula, which needs the person's approval, or leave value_input_option out to store it as text"
);

/** One tab of a spreadsheet. */
export const Tab = Schema.Struct({
  columns: Schema.Int,
  hidden: Schema.Boolean,
  index: Schema.Int.annotate({ description: "Its place, the first tab 0." }),
  rows: Schema.Int,
  sheet_id: Schema.Int,
  title: Schema.String,
  type: Schema.String.annotate({
    description:
      "GRID for cells; OBJECT for a chart alone, which has no cells; DATA_SOURCE for a connected database.",
  }),
});
export type Tab = typeof Tab.Type;

/** What a spreadsheet is, without its cells. */
export const About = Schema.Struct({
  locale: Schema.NullOr(Schema.String),
  named_ranges: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String.annotate({ description: "Pass it as a range." }),
      sheet_id: Schema.Int,
    })
  ),
  spreadsheet_id: Schema.String,
  tabs: Schema.Array(Tab),
  time_zone: Schema.NullOr(Schema.String),
  title: Schema.String,
  url: Schema.NullOr(Schema.String),
});

/** The values of one range, under the cell cap. */
export const Values = Schema.Struct({
  major_dimension: Schema.Literals(["ROWS", "COLUMNS"]),
  range: Schema.String.annotate({
    description:
      "The range read, as Google spells it. Trailing empty rows and columns are left out of rows.",
  }),
  rest_range: Schema.NullOr(Schema.String).annotate({
    description:
      "When truncated: the range of what was left out, to read next. Null otherwise.",
  }),
  rows: Rows,
  truncated: Schema.Boolean.annotate({
    description:
      "The answer reached the cell or byte limit shared by its ranges. Only whole rows or columns were kept.",
  }),
});
export type Values = typeof Values.Type;

/** What a write changed. */
export const Updated = Schema.Struct({
  cells: Schema.Int,
  columns: Schema.Int,
  range: Schema.String.annotate({ description: "The range written." }),
  rows: Schema.Int,
});

/** What several writes changed, in all and range by range. */
export const UpdatedAll = Schema.Struct({
  cells: Schema.Int,
  columns: Schema.Int,
  ranges: Schema.Array(Updated),
  rows: Schema.Int,
  tabs: Schema.Int.annotate({ description: "Tabs with a cell written." }),
});

export const Cleared = Schema.Struct({
  cleared_ranges: Schema.Array(Schema.String),
  spreadsheet_id: Schema.String,
});

const index = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

/** Rows and columns of one tab by number, counted from 0, the end left out. */
export const GridRange = Schema.Struct({
  end_column_index: Schema.optionalKey(index),
  end_row_index: Schema.optionalKey(index),
  sheet_id,
  start_column_index: Schema.optionalKey(index),
  start_row_index: Schema.optionalKey(index),
}).annotate({
  description:
    "Rows and columns of one tab, counted from 0, the end left out: rows 0 to 10 are rows 1 to 10. A side left out is unbounded.",
});

export const MetadataLocationType = Schema.Literals([
  "ROW",
  "COLUMN",
  "SHEET",
  "SPREADSHEET",
]);
export const MetadataVisibility = Schema.Literals(["DOCUMENT", "PROJECT"]);

/** One row or one column of a tab. */
export const DimensionRange = Schema.Struct({
  dimension: Schema.Literals(["ROWS", "COLUMNS"]),
  end_index: index,
  sheet_id,
  start_index: index,
});

/** Developer metadata looked up by what it is or where it is. */
export const MetadataLookup = Schema.Struct({
  location: Schema.optionalKey(
    Schema.Struct({
      dimension_range: Schema.optionalKey(DimensionRange),
      sheet_id: Schema.optionalKey(sheet_id),
      spreadsheet: Schema.optionalKey(Schema.Literal(true)),
    })
      .check(
        Schema.makeFilter(
          (location) =>
            Object.keys(location).length === 1 ||
            "exactly one of spreadsheet, sheet_id and dimension_range"
        )
      )
      .annotate({
        description:
          "Where it is attached, exactly one of: { spreadsheet: true }, { sheet_id } for a tab, or { dimension_range } for one row or column.",
      })
  ),
  location_matching_strategy: Schema.optionalKey(
    Schema.Literals(["EXACT_LOCATION", "INTERSECTING_LOCATION"])
  ),
  location_type: Schema.optionalKey(MetadataLocationType),
  metadata_id: Schema.optionalKey(Int32Id),
  metadata_key: Schema.optionalKey(Schema.String),
  metadata_value: Schema.optionalKey(Schema.String),
  visibility: Schema.optionalKey(MetadataVisibility),
})
  .check(
    Schema.makeFilter(
      (lookup) =>
        Object.keys(lookup).length > 0 || "at least one field to match by"
    ),
    Schema.makeFilter(
      (lookup) =>
        lookup.location_matching_strategy === undefined ||
        lookup.location !== undefined ||
        "location_matching_strategy needs a location"
    )
  )
  .annotate({
    description:
      "Matches metadata where every field given matches. location_matching_strategy needs location: EXACT_LOCATION only that place, INTERSECTING_LOCATION (unless given) also what crosses it.",
  });

/** What part of a spreadsheet to act on: an A1 range, a grid range or developer metadata. */
export const DataFilter = Schema.Union([
  Schema.Struct({ a1_range: Range }),
  Schema.Struct({ grid_range: GridRange }),
  Schema.Struct({ developer_metadata_lookup: MetadataLookup }),
]).annotate({
  description:
    "One of a1_range, grid_range, or developer_metadata_lookup (the cells the matching developer metadata is attached to).",
});
export type DataFilter = typeof DataFilter.Type;

export const DataFilters = Schema.Array(DataFilter).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(100)
);

/** Something of a spreadsheet's in Google's own form, to hand back to Google. */
export const GoogleObject = Schema.Record(Schema.String, Schema.Json);

const AsGoogleHasThem = Schema.optionalKey(Schema.Array(GoogleObject));
/** What a change of a spreadsheet's structure changed or deleted, which the version history may not keep. */
export const Before = Schema.Struct({
  developer_metadata: AsGoogleHasThem,
  filter_views: AsGoogleHasThem,
  missing: Schema.optionalKey(Schema.String).annotate({
    description:
      "In words, what of these could not be told; left out when nothing is. A batch whose answer was too large to hand on is done all the same, and this says so: do not send it again.",
  }),
  named_ranges: AsGoogleHasThem,
  properties: Schema.optionalKey(GoogleObject),
}).annotate({
  description:
    "What this call changed or deleted, as it was before it, in Google's own form, to set it back with google-sheets::spreadsheets::batch-update: named ranges and filter views, also those that went with a deleted tab, that changed or moved on a tab where rows, columns or cells were deleted, or that were built on a deleted table or named range; developer metadata that was changed or went with a deleted tab, row or column (what deleteDeveloperMetadata deleted is in the replies); and the spreadsheet's properties, its title among them. Only the kinds the call touched. Each names its old place, and lands on whatever is there now: put a deleted tab, row or column back first, where it was, and the tab with the same sheetId, or change the ids in what comes back. Google takes only one of a filter view's range, namedRangeId and tableId, so give back one.",
});
