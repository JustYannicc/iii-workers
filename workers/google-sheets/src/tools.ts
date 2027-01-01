// https://developers.google.com/workspace/sheets/api/reference/mcp
import { ServiceRefused } from "connect/service";
import { defineTools } from "connect/tools";
import { Effect, Schema } from "effect";
import { toolContent } from "google-suite/tool-content";

import type { DataFilter, getValues } from "./contracts.ts";
import { Spreadsheet } from "./google-spreadsheet.ts";
import { ValueRange } from "./google.ts";
import { service, TOOL_MARKS } from "./service.ts";

export const sheetsTools = defineTools(service.service, TOOL_MARKS);

export const spreadsheetByTools = <A extends object>(
  account: string | undefined,
  spreadsheetId: string,
  fields: readonly string[],
  schema: Schema.Codec<A, unknown>,
  range?: string
) =>
  sheetsTools
    .callTool(
      "get_spreadsheet",
      {
        account,
        arguments: {
          fields,
          includeGridData: range !== undefined,
          ...(range !== undefined && { ranges: [range] }),
          spreadsheetId,
        },
      },
      toolContent(schema)
    )
    .pipe(Effect.map(({ content }) => content));

// Google's tools take each field as a path from the spreadsheet, including through lists.
export const CELL_TOOL_FIELDS = [
  "sheets.properties.sheetId",
  "sheets.properties.title",
  "sheets.data.startRow",
  "sheets.data.startColumn",
  ...[
    "formattedValue",
    "userEnteredValue.formulaValue",
    "note",
    "hyperlink",
    "userEnteredFormat",
    "dataValidation",
    "chipRuns",
  ].map((name) => `sheets.data.rowData.values.${name}`),
];

export const STRUCTURE_TOOL_FIELDS = [
  "spreadsheetId",
  "properties",
  "namedRanges",
  "dataSources",
  "dataSourceSchedules",
  "developerMetadata",
  ...[
    "properties",
    "merges",
    "conditionalFormats",
    "filterViews",
    "protectedRanges",
    "basicFilter",
    "charts",
    "bandedRanges",
    "developerMetadata",
    "rowGroups",
    "columnGroups",
    "slicers",
    "tables",
  ].map((name) => `sheets.${name}`),
];

const ABOUT = [
  "spreadsheetId",
  "spreadsheetUrl",
  "properties.title",
  "properties.locale",
  "properties.timeZone",
  "sheets.properties.sheetId",
  "sheets.properties.title",
  "sheets.properties.index",
  "sheets.properties.sheetType",
  "sheets.properties.hidden",
  "sheets.properties.gridProperties.rowCount",
  "sheets.properties.gridProperties.columnCount",
  "namedRanges.namedRangeId",
  "namedRanges.name",
  "namedRanges.range.sheetId",
];

export const aboutByTools = (account: string | undefined, id: string) =>
  spreadsheetByTools(
    account,
    id,
    ABOUT,
    Spreadsheet.check(
      Schema.makeFilter(
        (answer) =>
          answer.spreadsheetId === id && (answer.sheets?.length ?? 0) > 0
      )
    )
  );

const unsupported = (reason: string) =>
  Effect.fail(
    new ServiceRefused({ reason, service: service.service.name, status: 400 })
  );

// One A1 filter selects one range. Separate calls cannot reproduce the order and grouping of
// matches for several filters, even when each of them names an A1 range.
export const oneRange = (
  filters: readonly DataFilter[]
): Effect.Effect<string, ServiceRefused> => {
  const [only] = filters;
  return filters.length === 1 && only !== undefined && "a1_range" in only
    ? Effect.succeed(only.a1_range)
    : unsupported(
        "Google's Sheets tools can read one a1_range filter at a time. They cannot match grid ranges or developer metadata."
      );
};

export const gridByTools = (
  account: string | undefined,
  id: string,
  range: string
) =>
  spreadsheetByTools(
    account,
    id,
    [
      ...ABOUT,
      "sheets.data.startRow",
      "sheets.data.startColumn",
      "sheets.data.rowData.values.formattedValue",
    ],
    Spreadsheet.check(
      Schema.makeFilter(
        (answer) =>
          answer.spreadsheetId === id &&
          answer.sheets?.length === 1 &&
          answer.sheets[0]?.data?.length === 1
      )
    ),
    range
  );

// get_values gives rows and omits trailing blanks. A transpose cannot tell a blank from an
// empty displayed value. Grid data does not say how values.get renders dates and errors.
type Options = Omit<typeof getValues.input.Type, "range">;

const Rows = ValueRange.check(
  Schema.makeFilter(
    (answer) => answer.range.length > 0 && answer.majorDimension !== "COLUMNS"
  )
);

export const valuesByTools = (input: Options, range: string) => {
  if (input.major_dimension === "COLUMNS") {
    return unsupported(
      "Google's Sheets tools return values by row. Use ROWS for major_dimension."
    );
  }
  if (
    input.value_render_option !== undefined &&
    input.value_render_option !== "FORMATTED_VALUE"
  ) {
    return unsupported(
      "Google's Sheets tools return formatted values only. Use FORMATTED_VALUE or read formulas with google-sheets::cells::get."
    );
  }
  if (input.date_time_render_option !== undefined) {
    return unsupported(
      "Google's Sheets tools have no date_time_render_option. Leave it out to read dates as shown."
    );
  }
  return sheetsTools.callTool(
    "get_values",
    {
      account: input.account,
      arguments: { range, spreadsheetId: input.spreadsheet_id },
    },
    Rows
  );
};
