/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The parts of Google Sheets' answers this worker reads; the rest is dropped. Google leaves a
// number that is 0 and a list that is empty out of its JSON, so those are optional here.
import { Schema } from "effect";

import { Cell } from "./contracts/shared.ts";

const Count = Schema.optionalKey(Schema.Int);

/** The path of a spreadsheet, and of its values API. */
export const spreadsheetPath = (id: string) =>
  `/v4/spreadsheets/${encodeURIComponent(id)}`;
export const valuesPath = (id: string, range: string) =>
  `${spreadsheetPath(id)}/values/${encodeURIComponent(range)}`;

// https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets.values#ValueRange
export const ValueRange = Schema.Struct({
  majorDimension: Schema.optionalKey(Schema.Literals(["ROWS", "COLUMNS"])),
  range: Schema.String,
  values: Schema.optionalKey(Schema.Array(Schema.Array(Cell))),
});
export type ValueRange = typeof ValueRange.Type;

// https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets.values/batchGetByDataFilter#response-body
export const MatchedValueRanges = Schema.Struct({
  valueRanges: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        dataFilters: Schema.optionalKey(
          Schema.Array(
            Schema.Struct({ a1Range: Schema.optionalKey(Schema.String) })
          )
        ),
        valueRange: ValueRange,
      })
    )
  ),
});

// https://developers.google.com/workspace/sheets/api/reference/rest/v4/UpdateValuesResponse
export const UpdateValuesResponse = Schema.Struct({
  updatedCells: Count,
  updatedColumns: Count,
  updatedRange: Schema.optionalKey(Schema.String),
  updatedRows: Count,
});
export type UpdateValuesResponse = typeof UpdateValuesResponse.Type;

// https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets.values/batchUpdate#response-body
// and, the same fields with a dataFilter on each response,
// https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets.values/batchUpdateByDataFilter#response-body
export const BatchUpdateValuesResponse = Schema.Struct({
  responses: Schema.optionalKey(Schema.Array(UpdateValuesResponse)),
  totalUpdatedCells: Count,
  totalUpdatedColumns: Count,
  totalUpdatedRows: Count,
  totalUpdatedSheets: Count,
});

// https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets.values/append#appendvaluesresponse
export const AppendValuesResponse = Schema.Struct({
  tableRange: Schema.optionalKey(Schema.String),
  updates: Schema.optionalKey(UpdateValuesResponse),
});

// https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets.values/clear#response-body
export const ClearValuesResponse = Schema.Struct({
  clearedRange: Schema.optionalKey(Schema.String),
  spreadsheetId: Schema.String,
});

// https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets.values/batchClear#response-body
// (batchClearByDataFilter answers the same).
export const BatchClearValuesResponse = Schema.Struct({
  clearedRanges: Schema.optionalKey(Schema.Array(Schema.String)),
  spreadsheetId: Schema.String,
});
