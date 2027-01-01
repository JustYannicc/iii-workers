/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What a person sees beyond values: the details of cells (formulas, notes, links, formats, rules,
// chips) and how a spreadsheet is built. Both read spreadsheets.get with a fields mask. The wide
// event gets ids and counts, never a cell, a note or a title.
import { byRoute, onItsWay } from "connect/tools";
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { cap, columnLetters, restOf } from "./cells.ts";
import { getCells, getStructure } from "./contracts.ts";
import type { CellInfo } from "./contracts/cells.ts";
import { SPREADSHEET } from "./google.ts";
import { readPart } from "./read-part.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";
import {
  CELL_TOOL_FIELDS,
  STRUCTURE_TOOL_FIELDS,
  spreadsheetByTools,
} from "./tools.ts";

const GoogleObject = Schema.Record(Schema.String, Schema.Json);
const Objects = Schema.optionalKey(Schema.Array(GoogleObject));

// https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets/cells#CellData
const CellData = Schema.Struct({
  chipRuns: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        chip: Schema.optionalKey(
          Schema.Struct({
            personProperties: Schema.optionalKey(
              Schema.Struct({ email: Schema.String })
            ),
            richLinkProperties: Schema.optionalKey(
              Schema.Struct({ uri: Schema.String })
            ),
          })
        ),
        startIndex: Schema.optionalKey(Schema.Int),
      })
    )
  ),
  dataValidation: Schema.optionalKey(GoogleObject),
  formattedValue: Schema.optionalKey(Schema.String),
  hyperlink: Schema.optionalKey(Schema.String),
  note: Schema.optionalKey(Schema.String),
  userEnteredFormat: Schema.optionalKey(GoogleObject),
  userEnteredValue: Schema.optionalKey(
    Schema.Struct({ formulaValue: Schema.optionalKey(Schema.String) })
  ),
});
type CellData = typeof CellData.Type;

const CellsAnswer = Schema.Struct({
  sheets: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        data: Schema.optionalKey(
          Schema.Array(
            Schema.Struct({
              rowData: Schema.optionalKey(
                Schema.Array(
                  Schema.Struct({
                    values: Schema.optionalKey(Schema.Array(CellData)),
                  })
                )
              ),
              startColumn: Schema.optionalKey(Schema.Int),
              startRow: Schema.optionalKey(Schema.Int),
            })
          )
        ),
        properties: Schema.Struct({
          sheetId: Schema.optionalKey(Schema.Int),
          title: Schema.String,
        }),
      })
    )
  ),
});

const CELL_FIELDS =
  "sheets(properties(sheetId,title),data(startRow,startColumn,rowData(values(formattedValue,userEnteredValue(formulaValue),note,hyperlink,userEnteredFormat,dataValidation,chipRuns))))";

/** A cell as a person sees it, or null when it holds nothing at all. */
const infoOf = (cell: CellData): CellInfo | null => {
  const info: CellInfo = {
    chips: (cell.chipRuns ?? []).flatMap((run) =>
      run.chip?.personProperties === undefined &&
      run.chip?.richLinkProperties === undefined
        ? []
        : [
            {
              person_email: run.chip.personProperties?.email ?? null,
              start_index: run.startIndex ?? 0,
              uri: run.chip.richLinkProperties?.uri ?? null,
            },
          ]
    ),
    format: cell.userEnteredFormat ?? null,
    formula: cell.userEnteredValue?.formulaValue ?? null,
    hyperlink: cell.hyperlink ?? null,
    note: cell.note ?? null,
    validation: cell.dataValidation ?? null,
    value: cell.formattedValue ?? null,
  };
  const empty =
    info.chips.length === 0 &&
    Object.entries(info).every(
      ([key, value]) => key === "chips" || value === null
    );
  return empty ? null : info;
};

const quoted = (title: string) => `'${title.replaceAll("'", "''")}'`;

export const getCellsLive = implement(getCells, (input) =>
  Effect.gen(function* cells() {
    const answer = yield* byRoute({
      api: () =>
        service
          .send({
            account: input.account,
            method: "GET",
            params: { spreadsheetId: input.spreadsheet_id },
            path: SPREADSHEET,
            query: {
              fields: CELL_FIELDS,
              // The fields mask is what brings the grid data; Google ignores includeGridData with one.
              includeGridData: true,
              ranges: input.range,
            },
          })
          .pipe(service.as(CellsAnswer)),
      tools: () =>
        spreadsheetByTools(
          input.account,
          input.spreadsheet_id,
          CELL_TOOL_FIELDS,
          CellsAnswer.check(
            Schema.makeFilter(
              ({ sheets }) =>
                sheets?.length === 1 && sheets[0]?.data?.length === 1
            )
          ),
          input.range
        ),
    }).pipe(onItsWay(service, input.account));
    const sheet = answer.sheets?.[0];
    const grid = sheet?.data?.[0];
    // Capped as Google answered, so only the rows kept are shaped cell by cell.
    const rows = (grid?.rowData ?? []).map((row) => row.values ?? []);
    const { maxCells } = yield* settings.get;
    const capped = cap(rows, maxCells, true);
    const startRow = grid?.startRow ?? 0;
    const startColumn = grid?.startColumn ?? 0;
    // A loop, not Math.max(...rows): spreading a large range's rows overflows the call stack.
    let width = 1;
    for (const row of rows) {
      width = Math.max(width, row.length);
    }
    const log = yield* EvlogLogger;
    log.set({ spreadsheet_id: input.spreadsheet_id });
    const rest = (lines: number) =>
      restOf(input.range, "ROWS", lines) ??
      // A tab's name or a named range: from the next row on, to the tab's end.
      (sheet === undefined
        ? null
        : `${quoted(sheet.properties.title)}!${columnLetters(startColumn + 1)}${startRow + lines + 1}:${columnLetters(startColumn + width)}`);
    const part = {
      rest_range: capped.truncated ? rest(capped.kept.length) : null,
      rows: capped.kept.map((row) => row.map(infoOf)),
      sheet_id: sheet?.properties.sheetId ?? 0,
      start_column: startColumn,
      start_row: startRow,
      truncated: capped.truncated,
    };
    return yield* readPart(
      [part],
      capped.total,
      (one, lines) => ({
        ...one,
        rows: one.rows.slice(0, lines),
        rest_range: rest(lines),
        truncated: true,
      }),
      ([kept = part]) => kept
    );
  })
);

// https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets#Spreadsheet
// and #Sheet: what a spreadsheet and each tab hold besides cells.
const StructureAnswer = Schema.Struct({
  dataSourceSchedules: Objects,
  dataSources: Objects,
  developerMetadata: Objects,
  namedRanges: Objects,
  properties: GoogleObject,
  sheets: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        bandedRanges: Objects,
        basicFilter: Schema.optionalKey(GoogleObject),
        charts: Objects,
        columnGroups: Objects,
        conditionalFormats: Objects,
        developerMetadata: Objects,
        filterViews: Objects,
        merges: Objects,
        properties: GoogleObject.check(
          Schema.makeFilter(
            (properties) =>
              typeof properties.title === "string" || "a tab with a title"
          )
        ),
        protectedRanges: Objects,
        rowGroups: Objects,
        slicers: Objects,
        tables: Objects,
      })
    )
  ),
  spreadsheetId: Schema.String,
});

const STRUCTURE_FIELDS =
  "spreadsheetId,properties,namedRanges,dataSources,dataSourceSchedules,developerMetadata,sheets(properties,merges,conditionalFormats,filterViews,protectedRanges,basicFilter,charts,bandedRanges,developerMetadata,rowGroups,columnGroups,slicers,tables)";

export const getStructureLive = implement(getStructure, (input) =>
  Effect.gen(function* structure() {
    const answer = yield* byRoute({
      api: () =>
        service
          .send({
            account: input.account,
            method: "GET",
            params: { spreadsheetId: input.spreadsheet_id },
            path: SPREADSHEET,
            query: { fields: STRUCTURE_FIELDS, includeGridData: false },
          })
          .pipe(service.as(StructureAnswer)),
      tools: () =>
        spreadsheetByTools(
          input.account,
          input.spreadsheet_id,
          STRUCTURE_TOOL_FIELDS,
          StructureAnswer.check(
            Schema.makeFilter(
              (book) =>
                book.spreadsheetId === input.spreadsheet_id &&
                Schema.is(Schema.String)(book.properties.title) &&
                (book.sheets?.length ?? 0) > 0 &&
                book.sheets?.every(
                  ({ properties }) =>
                    properties.sheetId === undefined ||
                    Schema.is(Schema.Int)(properties.sheetId)
                ) === true
            )
          )
        ),
    }).pipe(onItsWay(service, input.account));
    const tabs = (answer.sheets ?? []).map((sheet) => ({
      banded_ranges: sheet.bandedRanges ?? [],
      basic_filter: sheet.basicFilter ?? null,
      charts: sheet.charts ?? [],
      column_groups: sheet.columnGroups ?? [],
      conditional_formats: sheet.conditionalFormats ?? [],
      developer_metadata: sheet.developerMetadata ?? [],
      filter_views: sheet.filterViews ?? [],
      merges: sheet.merges ?? [],
      properties: sheet.properties,
      protected_ranges: sheet.protectedRanges ?? [],
      row_groups: sheet.rowGroups ?? [],
      // Google leaves sheetId out for the tab whose id is 0.
      sheet_id:
        typeof sheet.properties.sheetId === "number"
          ? sheet.properties.sheetId
          : 0,
      slicers: sheet.slicers ?? [],
      tables: sheet.tables ?? [],
      title:
        typeof sheet.properties.title === "string"
          ? sheet.properties.title
          : "",
    }));
    const log = yield* EvlogLogger;
    log.set({
      charts: tabs.reduce((sum, tab) => sum + tab.charts.length, 0),
      spreadsheet_id: input.spreadsheet_id,
      tabs: tabs.length,
    });
    return {
      data_source_schedules: answer.dataSourceSchedules ?? [],
      data_sources: answer.dataSources ?? [],
      developer_metadata: answer.developerMetadata ?? [],
      named_ranges: answer.namedRanges ?? [],
      properties: answer.properties,
      spreadsheet_id: answer.spreadsheetId,
      tabs,
    };
  })
);
