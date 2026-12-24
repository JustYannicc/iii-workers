/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The parts of Google's Spreadsheet resource this worker reads, and how they become a tab and
// what a spreadsheet is. Google leaves a number that is 0, and a list that is empty, out of its
// JSON, so those are optional here.
import { Schema } from "effect";

import type { Tab } from "./contracts/shared.ts";

const Count = Schema.optionalKey(Schema.Int);

// https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets/sheets#SheetProperties
export const SheetProperties = Schema.Struct({
  gridProperties: Schema.optionalKey(
    Schema.Struct({ columnCount: Count, rowCount: Count })
  ),
  hidden: Schema.optionalKey(Schema.Boolean),
  index: Count,
  sheetId: Count,
  sheetType: Schema.optionalKey(Schema.String),
  title: Schema.String,
});
export type SheetProperties = typeof SheetProperties.Type;

// https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets/sheets#GridData,
// asked for formattedValue only.
const GridData = Schema.Struct({
  rowData: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        values: Schema.optionalKey(
          Schema.Array(
            Schema.Struct({ formattedValue: Schema.optionalKey(Schema.String) })
          )
        ),
      })
    )
  ),
  startColumn: Count,
  startRow: Count,
});
export type GridData = typeof GridData.Type;

// https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets#Spreadsheet
// and #NamedRange there.
export const Spreadsheet = Schema.Struct({
  namedRanges: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        name: Schema.String,
        namedRangeId: Schema.String,
        range: Schema.optionalKey(Schema.Struct({ sheetId: Count })),
      })
    )
  ),
  properties: Schema.Struct({
    locale: Schema.optionalKey(Schema.String),
    timeZone: Schema.optionalKey(Schema.String),
    title: Schema.String,
  }),
  sheets: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        data: Schema.optionalKey(Schema.Array(GridData)),
        properties: SheetProperties,
      })
    )
  ),
  spreadsheetId: Schema.String,
  spreadsheetUrl: Schema.optionalKey(Schema.String),
});
export type Spreadsheet = typeof Spreadsheet.Type;

// https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets/batchUpdate#response-body
export const BatchUpdateSpreadsheetResponse = Schema.Struct({
  replies: Schema.optionalKey(
    Schema.Array(Schema.Record(Schema.String, Schema.Json))
  ),
  spreadsheetId: Schema.String,
  /** Only where it was asked for. */
  updatedSpreadsheet: Schema.optionalKey(Schema.Json),
});

const PROPERTIES =
  "properties(sheetId,title,index,sheetType,hidden,gridProperties(rowCount,columnCount))";

/** What a spreadsheet is asked for: no cells, only what the functions answer. */
export const SPREADSHEET_FIELDS = `spreadsheetId,spreadsheetUrl,properties(title,locale,timeZone),sheets(${PROPERTIES}),namedRanges(namedRangeId,name,range(sheetId))`;

/** The same, and the cells data filters select, as shown in the sheet. */
export const GRID_FIELDS = `spreadsheetId,spreadsheetUrl,properties(title,locale,timeZone),sheets(${PROPERTIES},data(startRow,startColumn,rowData(values(formattedValue)))),namedRanges(namedRangeId,name,range(sheetId))`;

export const tabOf = (properties: SheetProperties): Tab => ({
  columns: properties.gridProperties?.columnCount ?? 0,
  hidden: properties.hidden ?? false,
  index: properties.index ?? 0,
  rows: properties.gridProperties?.rowCount ?? 0,
  sheet_id: properties.sheetId ?? 0,
  title: properties.title,
  type: properties.sheetType ?? "GRID",
});

export const aboutOf = (spreadsheet: Spreadsheet) => ({
  locale: spreadsheet.properties.locale ?? null,
  named_ranges: (spreadsheet.namedRanges ?? []).map((each) => ({
    id: each.namedRangeId,
    name: each.name,
    sheet_id: each.range?.sheetId ?? 0,
  })),
  spreadsheet_id: spreadsheet.spreadsheetId,
  tabs: (spreadsheet.sheets ?? []).map((each) => tabOf(each.properties)),
  time_zone: spreadsheet.properties.timeZone ?? null,
  title: spreadsheet.properties.title,
  url: spreadsheet.spreadsheetUrl ?? null,
});
