// google-sheets::spreadsheets::batch-update and google-sheets::tabs::* against a stand-in for connect: the
// requests Google is sent, and what is made of its replies. Which requests a batch takes, and what is
// looked at first, is in runs.test.ts.
import assert from "node:assert/strict";

import { withConnect } from "connect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import { addTab, batchUpdateSpreadsheet, copyTab } from "../src/contracts.ts";
import { functions, ID } from "./harness.ts";

const BATCH = `/v4/spreadsheets/${ID}:batchUpdate`;

test("Google's requests are sent as given, and the replies come back in order", async () => {
  const requests = [
    {
      repeatCell: {
        cell: { userEnteredFormat: { textFormat: { bold: true } } },
        fields: "userEnteredFormat.textFormat.bold",
        range: { endRowIndex: 1, sheetId: 0 },
      },
    },
    { addSheet: { properties: { title: "Q1" } } },
  ];
  const { run, sent } = withConnect(functions(), {
    body: {
      replies: [{}, { addSheet: { properties: { sheetId: 9, title: "Q1" } } }],
      spreadsheetId: ID,
    },
    status: 200,
  });
  const result = await run(
    call(batchUpdateSpreadsheet, { requests, spreadsheet_id: ID })
  );
  assert.deepEqual(sent, [
    {
      body: { requests },
      method: "POST",
      path: BATCH,
      service: "google-sheets",
    },
  ]);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    before: {},
    replies: [{}, { addSheet: { properties: { sheetId: 9, title: "Q1" } } }],
    spreadsheet_id: ID,
  });
});

test("a request that is not one kind and its body is refused before anything is sent", async () => {
  const { run, sent } = withConnect(functions(), { body: {}, status: 200 });
  const results = await Promise.all(
    [
      [{}],
      [{ addSheet: {}, deleteSheet: { sheetId: 1 } }],
      [{ "Add-Sheet": {} }],
      [],
    ].map(
      async (requests) =>
        await run(
          call(batchUpdateSpreadsheet, { requests, spreadsheet_id: ID })
        )
    )
  );
  assert.deepEqual(
    results.map((each) => each._tag),
    ["Failure", "Failure", "Failure", "Failure"]
  );
  assert.equal(sent.length, 0);
});

test("adding a tab is one addSheet request, answered with the new tab", async () => {
  const { run, sent } = withConnect(functions(), {
    body: {
      replies: [
        {
          addSheet: {
            properties: {
              gridProperties: { columnCount: 5, rowCount: 100 },
              index: 1,
              sheetId: 123,
              sheetType: "GRID",
              title: "Q1",
            },
          },
        },
      ],
      spreadsheetId: ID,
    },
    status: 200,
  });
  const result = await run(
    call(addTab, { columns: 5, rows: 100, spreadsheet_id: ID, title: "Q1" })
  );
  assert.deepEqual(sent[0]?.body, {
    requests: [
      {
        addSheet: {
          properties: {
            gridProperties: { columnCount: 5, rowCount: 100 },
            title: "Q1",
          },
        },
      },
    ],
  });
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    columns: 5,
    hidden: false,
    index: 1,
    rows: 100,
    sheet_id: 123,
    title: "Q1",
    type: "GRID",
  });
});

test("a destination that is not an id, or a negative sheet id, is never sent", async () => {
  const { run, sent } = withConnect(functions(), { body: {}, status: 200 });
  const results = await Promise.all(
    [{ destination_spreadsheet_id: "../x", sheet_id: 0 }, { sheet_id: -1 }].map(
      async (input) =>
        await run(call(copyTab, { ...input, spreadsheet_id: ID }))
    )
  );
  assert.deepEqual(
    results.map((each) => each._tag),
    ["Failure", "Failure"]
  );
  assert.equal(sent.length, 0);
});
