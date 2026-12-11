// The contracts of a table's rows, columns and cells: what the table's right-click menu and
// Format > Table do. A table is named by the index it starts at, rows and columns from 0.
// https://developers.google.com/workspace/docs/api/reference/rest/v1/documents/request
import { Schema } from "effect";
import { writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";

import {
  Edited,
  Failure,
  fieldMask,
  plain,
  Position,
  segmentId,
  styleChecked,
  styleOf,
  tableStart,
  target,
} from "./fields.ts";

const table = {
  ...target,
  segment_id: segmentId,
  table_start_index: tableStart,
};

/** Column widths, which Google cannot change as a suggestion. */
const plainTable = {
  ...plain,
  segment_id: segmentId,
  table_start_index: tableStart,
};

const row = Position.annotate({ description: "The row, from 0." });
const column = Position.annotate({ description: "The column, from 0." });
const span = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));

export const insertTableRow = defineFunction({
  ...writes,
  description:
    "Adds an empty row to a table of a Google Doc, below the row given or above it.",
  error: Failure,
  id: "google-docs::table-rows::insert",
  input: Schema.Struct({
    ...table,
    above: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "Above the row; below unless given.",
      })
    ),
    row,
  }),
  output: Edited,
});

export const deleteTableRow = defineFunction({
  ...writes,
  description:
    "Deletes a row of a table of a Google Doc; deleting the last row deletes the table.",
  error: Failure,
  id: "google-docs::table-rows::delete",
  input: Schema.Struct({ ...table, row }),
  output: Edited,
});

export const insertTableColumn = defineFunction({
  ...writes,
  description:
    "Adds an empty column to a table of a Google Doc, right of the column given or left of it.",
  error: Failure,
  id: "google-docs::table-columns::insert",
  input: Schema.Struct({
    ...table,
    column,
    left: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "Left of the column; right unless given.",
      })
    ),
  }),
  output: Edited,
});

export const deleteTableColumn = defineFunction({
  ...writes,
  description: "Deletes a column of a table of a Google Doc.",
  error: Failure,
  id: "google-docs::table-columns::delete",
  input: Schema.Struct({ ...table, column }),
  output: Edited,
});

const block = {
  column,
  column_span: span.annotate({ description: "How many columns." }),
  row,
  row_span: span.annotate({ description: "How many rows." }),
};

export const mergeTableCells = defineFunction({
  ...writes,
  description:
    "Merges a rectangle of cells of a table of a Google Doc into one; their text joins in the first cell.",
  error: Failure,
  id: "google-docs::table-cells::merge",
  input: Schema.Struct({ ...table, ...block }),
  output: Edited,
});

export const unmergeTableCells = defineFunction({
  ...writes,
  description: "Splits merged cells of a table of a Google Doc back apart.",
  error: Failure,
  id: "google-docs::table-cells::unmerge",
  input: Schema.Struct({ ...table, ...block }),
  output: Edited,
});

export const updateTableCellStyle = defineFunction({
  ...writes,
  description:
    "Styles cells of a table of a Google Doc: background colour, borders, padding, vertical alignment. A rectangle of cells, or every cell when row and column are left out.",
  error: Failure,
  id: "google-docs::table-cells::update-style",
  input: Schema.Struct({
    ...table,
    column: Schema.optionalKey(column),
    column_span: Schema.optionalKey(span),
    fields: fieldMask,
    row: Schema.optionalKey(row),
    row_span: Schema.optionalKey(span),
    style: styleOf(
      '{ "backgroundColor": { "color": { "rgbColor": { "red": 1, "green": 0.9, "blue": 0.8 } } } }'
    ),
  }).check(
    styleChecked,
    Schema.makeFilter(
      (input: { readonly row?: number; readonly column?: number }) =>
        (input.row === undefined) === (input.column === undefined) ||
        "give both row and column, or neither for every cell"
    )
  ),
  output: Edited,
});

const indices = (what: string) =>
  Schema.optionalKey(
    Schema.Array(Position).annotate({
      description: `Which ${what}, from 0; every one when left out.`,
    })
  );

export const updateTableColumns = defineFunction({
  ...writes,
  description:
    "Sets the width of columns of a table of a Google Doc, fixed or evenly shared.",
  error: Failure,
  id: "google-docs::table-columns::update",
  input: Schema.Struct({
    ...plainTable,
    columns: indices("columns"),
    fields: fieldMask,
    style: styleOf(
      '{ "widthType": "FIXED_WIDTH", "width": { "magnitude": 120, "unit": "PT" } }; a width under 5 points is refused'
    ),
  }).check(styleChecked),
  output: Edited,
});

export const updateTableRowStyle = defineFunction({
  ...writes,
  description:
    "Sets the least height of rows of a table of a Google Doc, and whether a row may break across pages.",
  error: Failure,
  id: "google-docs::table-rows::update-style",
  input: Schema.Struct({
    ...table,
    fields: fieldMask,
    rows: indices("rows"),
    style: styleOf('{ "minRowHeight": { "magnitude": 30, "unit": "PT" } }'),
  }).check(styleChecked),
  output: Edited,
});

export const pinTableHeaderRows = defineFunction({
  ...writes,
  description:
    "Repeats the first rows of a table of a Google Doc at the top of every page it spans, as Table properties > Pin header rows does; 0 unpins them.",
  error: Failure,
  id: "google-docs::tables::pin-header-rows",
  input: Schema.Struct({ ...table, count: Position }),
  output: Edited,
});
