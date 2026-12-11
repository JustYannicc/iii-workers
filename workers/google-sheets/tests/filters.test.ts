// Data filters and the functions built on them, against a stand-in for connect: values read,
// written and cleared by filter, ranges cleared together, a spreadsheet read by filter, and one
// made.
import assert from "node:assert/strict";
import { test } from "node:test";

import { withConnect } from "connect/testing";
import { call } from "iii-effect";

import {
  batchClearValues,
  batchClearValuesByDataFilter,
  batchGetValuesByDataFilter,
  batchUpdateValuesByDataFilter,
  createSpreadsheet,
  getSpreadsheetByDataFilter,
} from "../src/contracts.ts";
import { functions, ID } from "./harness.ts";

const BASE = `/v4/spreadsheets/${ID}`;

await test("each kind of filter is sent in Google's own shape", async () => {
  const { run, sent } = withConnect(functions(), {
    body: { spreadsheetId: ID, valueRanges: [] },
    status: 200,
  });
  await run(
    call(batchGetValuesByDataFilter, {
      data_filters: [
        { a1_range: "Sheet1!A1:B2" },
        { grid_range: { end_row_index: 10, sheet_id: 0, start_row_index: 1 } },
        {
          developer_metadata_lookup: {
            location: {
              dimension_range: {
                dimension: "ROWS",
                end_index: 4,
                sheet_id: 7,
                start_index: 3,
              },
            },
            location_matching_strategy: "EXACT_LOCATION",
            metadata_key: "invoice",
          },
        },
      ],
      spreadsheet_id: ID,
      value_render_option: "UNFORMATTED_VALUE",
    })
  );
  assert.deepEqual(sent, [
    {
      body: {
        dataFilters: [
          { a1Range: "Sheet1!A1:B2" },
          { gridRange: { endRowIndex: 10, sheetId: 0, startRowIndex: 1 } },
          {
            developerMetadataLookup: {
              locationMatchingStrategy: "EXACT_LOCATION",
              metadataKey: "invoice",
              metadataLocation: {
                dimensionRange: {
                  dimension: "ROWS",
                  endIndex: 4,
                  sheetId: 7,
                  startIndex: 3,
                },
              },
            },
          },
        ],
        valueRenderOption: "UNFORMATTED_VALUE",
      },
      method: "POST",
      path: `${BASE}/values:batchGetByDataFilter`,
      service: "google-sheets",
    },
  ]);
});

await test("values read by filter come in Google's order under the shared cap", async () => {
  const { run } = withConnect(functions(2), {
    body: {
      spreadsheetId: ID,
      valueRanges: [
        { valueRange: { range: "Sheet1!A2:B10", values: [["a", "b"]] } },
        { valueRange: { range: "Sheet1!A4:B4", values: [["c", "d"]] } },
      ],
    },
    status: 200,
  });
  const result = await run(
    call(batchGetValuesByDataFilter, {
      data_filters: [{ developer_metadata_lookup: { metadata_key: "x" } }],
      spreadsheet_id: ID,
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.ranges.map((each) => [
      each.range,
      each.rows,
      each.rest_range,
    ]),
    [
      ["Sheet1!A2:B10", [["a", "b"]], null],
      ["Sheet1!A4:B4", [], "Sheet1!A4:B4"],
    ]
  );
});

await test("values written by filter send each filter with its rows, RAW unless asked", async () => {
  const { run, sent } = withConnect(functions(), {
    body: {
      responses: [
        {
          dataFilter: { a1Range: "Sheet1!A1" },
          updatedCells: 2,
          updatedColumns: 2,
          updatedRange: "Sheet1!A1:B1",
          updatedRows: 1,
        },
      ],
      spreadsheetId: ID,
      totalUpdatedCells: 2,
      totalUpdatedColumns: 2,
      totalUpdatedRows: 1,
      totalUpdatedSheets: 1,
    },
    status: 200,
  });
  const result = await run(
    call(batchUpdateValuesByDataFilter, {
      data: [{ data_filter: { a1_range: "Sheet1!A1" }, rows: [["x", 1]] }],
      spreadsheet_id: ID,
    })
  );
  assert.deepEqual(sent[0]?.body, {
    data: [{ dataFilter: { a1Range: "Sheet1!A1" }, values: [["x", 1]] }],
    valueInputOption: "RAW",
  });
  assert.equal(sent[0]?.path, `${BASE}/values:batchUpdateByDataFilter`);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    cells: 2,
    columns: 2,
    ranges: [{ cells: 2, columns: 2, range: "Sheet1!A1:B1", rows: 1 }],
    rows: 1,
    tabs: 1,
  });
});

await test("clearing several ranges, or what filters select, is one request each", async () => {
  const { run, sent } = withConnect(functions(), {
    body: { clearedRanges: ["Sheet1!A1:B2", "Q1!C3"], spreadsheetId: ID },
    status: 200,
  });
  const byRange = await run(
    call(batchClearValues, {
      ranges: ["Sheet1!A1:B2", "'Q1'!C3"],
      spreadsheet_id: ID,
    })
  );
  const byFilter = await run(
    call(batchClearValuesByDataFilter, {
      data_filters: [{ grid_range: { sheet_id: 3 } }],
      spreadsheet_id: ID,
    })
  );
  assert.deepEqual(
    sent.map((each) => [each.path, each.body]),
    [
      [`${BASE}/values:batchClear`, { ranges: ["Sheet1!A1:B2", "'Q1'!C3"] }],
      [
        `${BASE}/values:batchClearByDataFilter`,
        { dataFilters: [{ gridRange: { sheetId: 3 } }] },
      ],
    ]
  );
  assert.ok(byRange._tag === "Success" && byFilter._tag === "Success");
  assert.deepEqual(byRange.success, {
    cleared_ranges: ["Sheet1!A1:B2", "Q1!C3"],
    spreadsheet_id: ID,
  });
});

await test("a spreadsheet read by filter asks for formatted values only, and caps them", async () => {
  const { run, sent } = withConnect(functions(3), {
    body: {
      properties: { title: "Budget" },
      sheets: [
        {
          data: [
            {
              rowData: [
                { values: [{ formattedValue: "a" }, { formattedValue: "b" }] },
                { values: [{ formattedValue: "c" }, {}] },
                { values: [{ formattedValue: "d" }] },
              ],
              startColumn: 1,
              startRow: 4,
            },
          ],
          properties: { sheetId: 7, title: "Data" },
        },
      ],
      spreadsheetId: ID,
    },
    status: 200,
  });
  const result = await run(
    call(getSpreadsheetByDataFilter, {
      data_filters: [{ a1_range: "Data!B5:C7" }],
      spreadsheet_id: ID,
    })
  );
  assert.equal(sent[0]?.path, `${BASE}:getByDataFilter`);
  assert.deepEqual(sent[0]?.body, {
    dataFilters: [{ a1Range: "Data!B5:C7" }],
    includeGridData: true,
  });
  assert.match(sent[0]?.query?.fields ?? "", /formattedValue/u);
  assert.ok(result._tag === "Success");
  assert.equal(result.success.title, "Budget");
  assert.deepEqual(result.success.grids, [
    {
      rows: [["a", "b"], ["c"]],
      sheet_id: 7,
      start_column: 1,
      start_row: 4,
      truncated: true,
    },
  ]);
});

await test("making a spreadsheet sends its title, locale and tabs, and answers what it is", async () => {
  const { run, sent } = withConnect(functions(), {
    body: {
      properties: {
        locale: "de_DE",
        timeZone: "America/Chicago",
        title: "Plan",
      },
      sheets: [{ properties: { sheetId: 0, title: "Tasks" } }],
      spreadsheetId: "new-id",
      spreadsheetUrl: "https://docs.google.com/spreadsheets/d/new-id/edit",
    },
    status: 200,
  });
  const result = await run(
    call(createSpreadsheet, { locale: "de_DE", tabs: ["Tasks"], title: "Plan" })
  );
  assert.deepEqual(sent[0]?.body, {
    properties: { locale: "de_DE", title: "Plan" },
    sheets: [{ properties: { title: "Tasks" } }],
  });
  assert.equal(sent[0]?.path, "/v4/spreadsheets");
  assert.ok(result._tag === "Success");
  assert.equal(result.success.spreadsheet_id, "new-id");
  assert.deepEqual(
    result.success.tabs.map((each) => each.title),
    ["Tasks"]
  );
});
