/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What a person sees in cells beyond their values: formulas, notes, links, formats, dropdowns
// and smart chips. Changed through google-sheets::spreadsheets::batch-update (updateCells,
// repeatCell); read here.
import { Schema } from "effect";
import { reads } from "google-suite";
import { defineFunction } from "iii-effect/contract";

import { account, ReadFailure, Range, spreadsheet_id } from "./shared.ts";

const GoogleObject = Schema.Record(Schema.String, Schema.Json);

export const CellInfo = Schema.Struct({
  chips: Schema.Array(
    Schema.Struct({
      person_email: Schema.NullOr(Schema.String),
      start_index: Schema.Int.annotate({
        description: "Where the chip sits in the cell's text (an @ there).",
      }),
      uri: Schema.NullOr(
        Schema.String.annotate({
          description: "A file or link chip's address.",
        })
      ),
    })
  ).annotate({ description: "Smart chips: people, files and links." }),
  format: Schema.NullOr(GoogleObject).annotate({
    description:
      "The format applied, as Google's CellFormat: numberFormat, textFormat (bold, italic, fontSize, foregroundColorStyle, link), backgroundColorStyle, borders, horizontalAlignment, wrapStrategy and the rest.",
  }),
  formula: Schema.NullOr(Schema.String),
  hyperlink: Schema.NullOr(Schema.String),
  note: Schema.NullOr(Schema.String),
  validation: Schema.NullOr(GoogleObject).annotate({
    description:
      "A dropdown, checkbox or other rule, as Google's DataValidationRule.",
  }),
  value: Schema.NullOr(
    Schema.String.annotate({ description: "As the sheet shows it." })
  ),
});
export type CellInfo = typeof CellInfo.Type;

export const getCells = defineFunction({
  title: "Show what cells look like",
  ...reads,
  description:
    "Reads what a person sees in the cells of one range beyond their values: each cell's shown value, formula, note, link, format, dropdown or checkbox rule, and smart chips. Rows are ragged as Google answers them: empty cells after a row's last filled one, and empty rows at the end, are left out; an empty cell before them is null, an empty row between others is []. Under the worker's maxCells setting, whole rows kept.",
  error: ReadFailure,
  id: "google-sheets::cells::get",
  input: Schema.Struct({ account, range: Range, spreadsheet_id }),
  output: Schema.Struct({
    rest_range: Schema.NullOr(Schema.String).annotate({
      description: "When truncated: where to read on from. Null otherwise.",
    }),
    rows: Schema.Array(Schema.Array(Schema.NullOr(CellInfo))),
    sheet_id: Schema.Int,
    start_column: Schema.Int.annotate({ description: "Counted from 0." }),
    start_row: Schema.Int.annotate({ description: "Counted from 0." }),
    truncated: Schema.Boolean,
  }),
});
