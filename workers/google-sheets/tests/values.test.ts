// google-sheets::values::* on a test worker with a stand-in for connect: what they ask connect to send,
// and what they make of Google's answers. No engine, no connect, no Google.
import assert from "node:assert/strict";

import { refusedWith, withConnect } from "connect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  appendValues,
  batchGetValues,
  batchUpdateValues,
  clearValues,
  getValues,
  ServiceRefused,
  updateValues,
} from "../src/contracts.ts";
import { functions, ID } from "./harness.ts";

const BASE = `/v4/spreadsheets/${ID}`;

test("reading a range sends it encoded in the path, with Google's options, and answers its rows", async () => {
  const { run, sent } = withConnect(functions(), {
    body: {
      majorDimension: "ROWS",
      range: "'My tab'!A1:C3",
      values: [
        ["Name", "Count", "Done"],
        ["Plants", 3, true],
      ],
    },
    status: 200,
  });
  const result = await run(
    call(getValues, {
      account: "work",
      range: "'My tab'!A1:C3",
      spreadsheet_id: ID,
      value_render_option: "UNFORMATTED_VALUE",
    })
  );
  assert.deepEqual(sent, [
    {
      account: "work",
      method: "GET",
      path: `${BASE}/values/'My%20tab'!A1%3AC3`,
      query: { valueRenderOption: "UNFORMATTED_VALUE" },
      service: "google-sheets",
    },
  ]);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    major_dimension: "ROWS",
    range: "'My tab'!A1:C3",
    rest_range: null,
    rows: [
      ["Name", "Count", "Done"],
      ["Plants", 3, true],
    ],
    truncated: false,
  });
});

test("an empty range is no rows", async () => {
  const { run } = withConnect(functions(), {
    body: { majorDimension: "ROWS", range: "Sheet1!A1:B2" },
    status: 200,
  });
  const result = await run(
    call(getValues, { range: "Sheet1!A1:B2", spreadsheet_id: ID })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.rows, []);
});

test("a range over the cell cap keeps whole rows and names the rest", async () => {
  const { run } = withConnect(functions(4), {
    body: {
      majorDimension: "ROWS",
      range: "Sheet1!A1:B1000",
      values: [
        [1, 2],
        [3, 4],
        [5, 6],
      ],
    },
    status: 200,
  });
  const result = await run(
    call(getValues, { range: "Sheet1", spreadsheet_id: ID })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    major_dimension: "ROWS",
    range: "Sheet1!A1:B1000",
    rest_range: "Sheet1!A3:B1000",
    rows: [
      [1, 2],
      [3, 4],
    ],
    truncated: true,
  });
});

test("several ranges go in one JSON body and share the cell cap", async () => {
  const { run, sent } = withConnect(functions(3), {
    body: {
      spreadsheetId: ID,
      valueRanges: [
        {
          dataFilters: [{ a1Range: "A!A1:B2" }],
          valueRange: { range: "A!A1:B2", values: [["a", "b"]] },
        },
        {
          dataFilters: [{ a1Range: "B!A1:B2" }],
          valueRange: { range: "B!A1:B2", values: [["c", "d"]] },
        },
      ],
    },
    status: 200,
  });
  const result = await run(
    call(batchGetValues, {
      major_dimension: "ROWS",
      ranges: ["A!A1:B2", "B!A1:B2"],
      spreadsheet_id: ID,
    })
  );
  assert.deepEqual(sent, [
    {
      body: {
        dataFilters: [{ a1Range: "A!A1:B2" }, { a1Range: "B!A1:B2" }],
        majorDimension: "ROWS",
      },
      method: "POST",
      path: `${BASE}/values:batchGetByDataFilter`,
      service: "google-sheets",
    },
  ]);
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.ranges.map((each) => [
      each.rows,
      each.truncated,
      each.rest_range,
    ]),
    [
      [[["a", "b"]], false, null],
      [[], true, "B!A1:B2"],
    ]
  );
});

test("writing a range puts the rows as Google's ValueRange, RAW unless asked", async () => {
  const { run, sent } = withConnect(functions(), {
    body: {
      spreadsheetId: ID,
      updatedCells: 4,
      updatedColumns: 2,
      updatedRange: "Sheet1!A1:B2",
      updatedRows: 2,
    },
    status: 200,
  });
  const result = await run(
    call(updateValues, {
      range: "Sheet1!A1",
      rows: [
        ["=SUM(B1)", null],
        ["", 2],
      ],
      spreadsheet_id: ID,
    })
  );
  assert.deepEqual(sent, [
    {
      body: {
        range: "Sheet1!A1",
        values: [
          ["=SUM(B1)", null],
          ["", 2],
        ],
      },
      method: "PUT",
      path: `${BASE}/values/Sheet1!A1`,
      query: { valueInputOption: "RAW" },
      service: "google-sheets",
    },
  ]);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    cells: 4,
    columns: 2,
    range: "Sheet1!A1:B2",
    rows: 2,
  });
});

test("writing several ranges sends one batch and adds up what changed", async () => {
  const { run, sent } = withConnect(functions(), {
    body: {
      responses: [
        {
          spreadsheetId: ID,
          updatedCells: 1,
          updatedColumns: 1,
          updatedRange: "A!A1",
          updatedRows: 1,
        },
        { spreadsheetId: ID, updatedRange: "B!A1" },
      ],
      spreadsheetId: ID,
      totalUpdatedCells: 1,
      totalUpdatedColumns: 1,
      totalUpdatedRows: 1,
      totalUpdatedSheets: 1,
    },
    status: 200,
  });
  const result = await run(
    call(batchUpdateValues, {
      data: [
        { range: "A!A1", rows: [[1]] },
        { major_dimension: "COLUMNS", range: "B!A1", rows: [[null]] },
      ],
      spreadsheet_id: ID,
      value_input_option: "USER_ENTERED",
    })
  );
  assert.deepEqual(sent[0]?.body, {
    data: [
      { range: "A!A1", values: [[1]] },
      { majorDimension: "COLUMNS", range: "B!A1", values: [[null]] },
    ],
    valueInputOption: "USER_ENTERED",
  });
  assert.equal(sent[0]?.path, `${BASE}/values:batchUpdate`);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    cells: 1,
    columns: 1,
    ranges: [
      { cells: 1, columns: 1, range: "A!A1", rows: 1 },
      { cells: 0, columns: 0, range: "B!A1", rows: 0 },
    ],
    rows: 1,
    tabs: 1,
  });
});

test("appending inserts rows after the table and says where the table was", async () => {
  const { run, sent } = withConnect(functions(), {
    body: {
      spreadsheetId: ID,
      tableRange: "Sheet1!A1:B3",
      updates: {
        spreadsheetId: ID,
        updatedCells: 2,
        updatedColumns: 2,
        updatedRange: "Sheet1!A4:B4",
        updatedRows: 1,
      },
    },
    status: 200,
  });
  const result = await run(
    call(appendValues, {
      range: "Sheet1",
      rows: [["x", 1]],
      spreadsheet_id: ID,
    })
  );
  assert.deepEqual(sent[0]?.path, `${BASE}/values/Sheet1:append`);
  assert.deepEqual(sent[0]?.query, {
    insertDataOption: "INSERT_ROWS",
    valueInputOption: "RAW",
  });
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    cells: 2,
    columns: 2,
    range: "Sheet1!A4:B4",
    rows: 1,
    table_range: "Sheet1!A1:B3",
  });
});

test("appending to an empty tab has no table", async () => {
  const { run } = withConnect(functions(), {
    body: { spreadsheetId: ID, updates: { updatedRange: "Sheet1!A1:A1" } },
    status: 200,
  });
  const result = await run(
    call(appendValues, { range: "Sheet1", rows: [["x"]], spreadsheet_id: ID })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.table_range, null);
});

test("clearing a range posts to its :clear", async () => {
  const { run, sent } = withConnect(functions(), {
    body: { clearedRange: "Sheet1!A1:B2", spreadsheetId: ID },
    status: 200,
  });
  const result = await run(
    call(clearValues, { range: "Sheet1!A1:B2", spreadsheet_id: ID })
  );
  assert.equal(sent[0]?.path, `${BASE}/values/Sheet1!A1%3AB2:clear`);
  assert.equal(sent[0]?.method, "POST");
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    cleared_range: "Sheet1!A1:B2",
    spreadsheet_id: ID,
  });
});

test("an id or a range that could leave the spreadsheet's path is never sent", async () => {
  const { run, sent } = withConnect(functions(), { body: {}, status: 200 });
  const results = await Promise.all(
    [
      { range: "A1", spreadsheet_id: "../x" },
      { range: "..", spreadsheet_id: ID },
      { range: ".", spreadsheet_id: ID },
      { range: "", spreadsheet_id: ID },
    ].map(async (input) => await run(call(getValues, input)))
  );
  assert.deepEqual(
    results.map((each) => each._tag),
    ["Failure", "Failure", "Failure", "Failure"]
  );
  assert.equal(sent.length, 0);
  // A range with a slash stays one segment of the path.
  await run(call(getValues, { range: "../x", spreadsheet_id: ID }));
  assert.equal(sent[0]?.path, `${BASE}/values/..%2Fx`);
});

test("Google's refusal reaches the caller by its status and code, never its words, which echo the range", async () => {
  const { run } = withConnect(functions(), {
    body: {
      error: {
        code: 400,
        message: "Unable to parse range: Nope!A1",
        status: "INVALID_ARGUMENT",
      },
    },
    status: 400,
  });
  const result = await run(
    call(getValues, { range: "Nope!A1", spreadsheet_id: ID })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceRefused
  );
  assert.deepEqual(refusedWith(result.failure), {
    code: "INVALID_ARGUMENT",
    status: 400,
  });
  assert.ok(!result.failure.message.includes("Nope"));
});

test("several ranges come back in the order asked, and a range left out whole is named as it is", async () => {
  // Google promises no order: here it answers the second range first.
  const { run } = withConnect(functions(2), {
    body: {
      spreadsheetId: ID,
      valueRanges: [
        {
          dataFilters: [{ a1Range: "B!K1" }],
          valueRange: { range: "B!K1", values: [["k"]] },
        },
        {
          dataFilters: [{ a1Range: "A!A1:B2" }],
          valueRange: { range: "A!A1:B2", values: [["a", "b"]] },
        },
      ],
    },
    status: 200,
  });
  const result = await run(
    call(batchGetValues, { ranges: ["A!A1:B2", "B!K1"], spreadsheet_id: ID })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.ranges.map((each) => [
      each.range,
      each.rows,
      each.rest_range,
    ]),
    [
      ["A!A1:B2", [["a", "b"]], null],
      ["B!K1", [], "B!K1"],
    ]
  );
});
