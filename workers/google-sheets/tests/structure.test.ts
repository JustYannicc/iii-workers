// google-sheets::spreadsheets::batch-update and google-sheets::tabs::* against a stand-in for connect: the
// requests Google is sent, and what is made of its replies.
import assert from "node:assert/strict";
import { test } from "node:test";

import { call } from "iii-effect";
import { withConnect } from "signalbox-connect/testing";

import {
  addTab,
  batchUpdateSpreadsheet,
  copyTab,
  deleteTab,
  renameTab,
} from "../src/contracts.ts";
import { functions, ID } from "./harness.ts";

const BATCH = `/v4/spreadsheets/${ID}:batchUpdate`;

await test("Google's requests are sent as given, and the replies come back in order", async () => {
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
    replies: [{}, { addSheet: { properties: { sheetId: 9, title: "Q1" } } }],
    spreadsheet_id: ID,
  });
});

await test("a request that is not one kind and its body is refused before anything is sent", async () => {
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

await test("adding a tab is one addSheet request, answered with the new tab", async () => {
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

await test("renaming and deleting a tab name it by sheet id", async () => {
  const { run, sent } = withConnect(functions(), {
    body: { replies: [{}], spreadsheetId: ID },
    status: 200,
  });
  const renamed = await run(
    call(renameTab, { sheet_id: 0, spreadsheet_id: ID, title: "Budget" })
  );
  const deleted = await run(
    call(deleteTab, { sheet_id: 7, spreadsheet_id: ID })
  );
  assert.deepEqual(
    sent.map((each) => each.body),
    [
      {
        requests: [
          {
            updateSheetProperties: {
              fields: "title",
              properties: { sheetId: 0, title: "Budget" },
            },
          },
        ],
      },
      { requests: [{ deleteSheet: { sheetId: 7 } }] },
    ]
  );
  assert.ok(renamed._tag === "Success" && deleted._tag === "Success");
  assert.deepEqual(renamed.success, { sheet_id: 0, title: "Budget" });
  assert.deepEqual(deleted.success, { sheet_id: 7, spreadsheet_id: ID });
});

await test("copying a tab posts to its copyTo with the destination, and answers the new tab", async () => {
  const { run, sent } = withConnect(functions(), {
    body: {
      gridProperties: { columnCount: 26, rowCount: 1000 },
      index: 3,
      sheetId: 555,
      sheetType: "GRID",
      title: "Copy of Sheet1",
    },
    status: 200,
  });
  const result = await run(
    call(copyTab, {
      destination_spreadsheet_id: "other-sheet",
      sheet_id: 0,
      spreadsheet_id: ID,
    })
  );
  assert.deepEqual(sent, [
    {
      body: { destinationSpreadsheetId: "other-sheet" },
      method: "POST",
      path: `/v4/spreadsheets/${ID}/sheets/0:copyTo`,
      service: "google-sheets",
    },
  ]);
  assert.ok(result._tag === "Success");
  assert.equal(result.success.destination_spreadsheet_id, "other-sheet");
  assert.equal(result.success.tab.sheet_id, 555);
});

await test("a destination that is not an id, or a negative sheet id, is never sent", async () => {
  const { run, sent } = withConnect(functions(), { body: {}, status: 200 });
  const results = await Promise.all(
    [
      { destination_spreadsheet_id: "../x", sheet_id: 0 },
      { destination_spreadsheet_id: "ok", sheet_id: -1 },
    ].map(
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
