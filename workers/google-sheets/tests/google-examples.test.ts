// Google's own examples of batches go through as they are, with ids filled in; what they replace
// unsaid is refused with the way that says it.
// https://developers.google.com/workspace/sheets/api/samples/formatting
// https://developers.google.com/workspace/sheets/api/samples/data
// https://developers.google.com/workspace/sheets/api/samples/rowcolumn
// https://developers.google.com/workspace/sheets/api/samples/pivot-tables
// https://developers.google.com/workspace/sheets/api/samples/charts
// https://developers.google.com/workspace/sheets/api/samples/conditional-formatting
// https://developers.google.com/workspace/sheets/api/samples/sheet
import assert from "node:assert/strict";

import type { Schema } from "effect";
import { untyped } from "google-suite/testing";
import { test } from "vitest";

import { batchUpdateSpreadsheet } from "../src/contracts.ts";
import { asked } from "./approvals.ts";
import type { There } from "./approvals.ts";
import { ID } from "./harness.ts";

const cellsOf = (
  startRowIndex: number,
  endRowIndex: number,
  startColumnIndex: number,
  endColumnIndex: number
) => ({
  endColumnIndex,
  endRowIndex,
  sheetId: 0,
  startColumnIndex,
  startRowIndex,
});
const numbered = (column: number, type: string, pattern: string) => ({
  repeatCell: {
    cell: { userEnteredFormat: { numberFormat: { pattern, type } } },
    fields: "userEnteredFormat.numberFormat",
    range: cellsOf(0, 10, column, column + 1),
  },
});
const sized = (dimension: string, endIndex: number, pixelSize: number) => ({
  updateDimensionProperties: {
    fields: "pixelSize",
    properties: { pixelSize },
    range: { dimension, endIndex, sheetId: 0, startIndex: 0 },
  },
});
const sources = (column: number) => ({
  sourceRange: { sources: [cellsOf(0, 6, column, column + 1)] },
});
const axis = (position: string, title: string) => ({
  format: { bold: true, fontSize: 24, italic: true },
  position,
  title,
});
const CHART = {
  basicChart: {
    axis: [axis("BOTTOM_AXIS", "Sales"), axis("LEFT_AXIS", "Model Numbers")],
    chartType: "BAR",
    domains: [{ domain: sources(0) }],
    headerCount: 1,
    legendPosition: "RIGHT_LEGEND",
    series: [1, 2, 3].map((column) => ({
      series: sources(column),
      targetAxis: "BOTTOM_AXIS",
    })),
  },
  title: "Model Q1 Sales",
};
const pivotAt = (cell: typeof Schema.Json.Type) => ({
  updateCells: {
    fields: "pivotTable",
    rows: [{ values: [cell] }],
    start: { columnIndex: 0, rowIndex: 49, sheetId: 0 },
  },
});

const EXAMPLES = {
  "a header row, colored and frozen": [
    {
      repeatCell: {
        cell: {
          userEnteredFormat: {
            backgroundColor: { blue: 0, green: 0, red: 0 },
            horizontalAlignment: "CENTER",
            textFormat: {
              bold: true,
              fontSize: 12,
              foregroundColor: { blue: 1, green: 1, red: 1 },
            },
          },
        },
        fields:
          "userEnteredFormat(backgroundColor,textFormat,horizontalAlignment)",
        range: { endRowIndex: 1, sheetId: 0, startRowIndex: 0 },
      },
    },
    {
      updateSheetProperties: {
        fields: "gridProperties.frozenRowCount",
        properties: { gridProperties: { frozenRowCount: 1 }, sheetId: 0 },
      },
    },
  ],
  "a pivot table": [
    pivotAt({
      pivotTable: {
        columns: [
          { showTotals: true, sortOrder: "ASCENDING", sourceColumnOffset: 4 },
        ],
        rows: [
          { showTotals: true, sortOrder: "ASCENDING", sourceColumnOffset: 0 },
        ],
        source: cellsOf(0, 20, 0, 7),
        valueLayout: "HORIZONTAL",
        values: [{ sourceColumnOffset: 3, summarizeFunction: "SUM" }],
      },
    }),
  ],
  "a pivot table taken away": [pivotAt({})],
  "a rule for what may be typed": [
    {
      setDataValidation: {
        range: cellsOf(0, 10, 0, 4),
        rule: {
          condition: {
            type: "NUMBER_GREATER",
            values: [{ userEnteredValue: "5" }],
          },
          inputMessage: "Value must be > 5",
          strict: true,
        },
      },
    },
  ],
  "a rule moved": [
    { updateConditionalFormatRule: { index: 0, newIndex: 2, sheetId: 0 } },
  ],
  "column widths and row heights": [
    sized("COLUMNS", 1, 160),
    sized("ROWS", 3, 40),
  ],
  "one formula in a range": [
    {
      repeatCell: {
        cell: { userEnteredValue: { formulaValue: "=FLOOR(A1*PI())" } },
        fields: "userEnteredValue",
        range: cellsOf(0, 10, 1, 4),
      },
    },
  ],
  "two number formats": [
    numbered(0, "DATE", "hh:mm:ss am/pm, ddd mmm dd yyyy"),
    numbered(1, "NUMBER", "#,##0.0000"),
  ],
};
const send = async (requests: readonly object[], there: There = {}) =>
  await asked(
    untyped(batchUpdateSpreadsheet),
    { requests, spreadsheet_id: ID },
    { there }
  );

for (const [what, requests] of Object.entries(EXAMPLES)) {
  test(`${what}: goes to Google unchanged`, async () => {
    const { changes, failure } = await send(requests);
    assert.deepEqual(
      changes.map(({ body }) => body),
      [{ requests }],
      String(failure)
    );
  });
}

test("a chart changed as Google's example does it, whole, goes to Google unchanged", async () => {
  const requests = [{ updateChartSpec: { chartId: 3, spec: CHART } }];
  const { changes, failure } = await send(requests, {
    charts: [{ chartId: 3, spec: { ...CHART, title: "Sales" } }],
  });
  assert.deepEqual(
    changes.map(({ body }) => body),
    [{ requests }],
    String(failure)
  );
});

test("Google's example that empties a tab, and the one that replaces a rule, name another way, which goes through", async () => {
  for (const [request, instead] of [
    [
      { updateCells: { fields: "userEnteredValue", range: { sheetId: 0 } } },
      [
        {
          repeatCell: {
            cell: {},
            fields: "userEnteredValue",
            range: { sheetId: 0 },
          },
        },
      ],
    ],
    [
      { updateConditionalFormatRule: { index: 0, rule: {}, sheetId: 0 } },
      [
        { deleteConditionalFormatRule: { index: 0, sheetId: 0 } },
        { addConditionalFormatRule: { index: 0, rule: {} } },
      ],
    ],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other, so each is seen alone
    const refused = await send([request]);
    assert.match(String(refused.failure), /invalid input/u);
    assert.equal(refused.sent.length, 0);
    // oxlint-disable-next-line no-await-in-loop -- as above
    const { changes, failure } = await send(instead);
    assert.deepEqual(changes[0]?.body, { requests: instead }, String(failure));
  }
});
