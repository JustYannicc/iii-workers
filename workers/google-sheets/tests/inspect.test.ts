// What a person sees beyond values, and what Google's API does not offer, against a stand-in for
// connect: cell details, how a spreadsheet is built, and the functions that refuse with a route.
import assert from "node:assert/strict";

import { withConnect } from "connect/testing";
import { bytesOf, MOST_BYTES } from "google-suite/answer-size";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  askGemini,
  getCells,
  getValues,
  getStructure,
  NotOffered,
  restoreVersion,
} from "../src/contracts.ts";
import { functions, ID } from "./harness.ts";

test("a range's cells come with formulas, notes, links, formats, rules and chips; empty ones are null", async () => {
  const { run, sent } = withConnect(functions(), {
    body: {
      sheets: [
        {
          data: [
            {
              rowData: [
                {
                  values: [
                    {
                      formattedValue: "3",
                      note: "Checked by Ada",
                      userEnteredFormat: { textFormat: { bold: true } },
                      userEnteredValue: { formulaValue: "=1+2" },
                    },
                    {},
                    {
                      chipRuns: [
                        {},
                        {
                          chip: {
                            personProperties: { email: "ada@example.com" },
                          },
                          startIndex: 4,
                        },
                      ],
                      dataValidation: { condition: { type: "BOOLEAN" } },
                      formattedValue: "Ask @",
                      hyperlink: "https://example.com",
                    },
                  ],
                },
              ],
              startColumn: 1,
              startRow: 4,
            },
          ],
          properties: { sheetId: 7, title: "Q1" },
        },
      ],
    },
    status: 200,
  });
  const result = await run(
    call(getCells, { range: "'Q1'!B5:D5", spreadsheet_id: ID })
  );
  assert.equal(sent[0]?.path, `/v4/spreadsheets/${ID}`);
  assert.equal(sent[0]?.query?.ranges, "'Q1'!B5:D5");
  assert.equal(sent[0]?.query?.includeGridData, "true");
  assert.match(sent[0]?.query?.fields ?? "", /note/u);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    rest_range: null,
    rows: [
      [
        {
          chips: [],
          format: { textFormat: { bold: true } },
          formula: "=1+2",
          hyperlink: null,
          note: "Checked by Ada",
          validation: null,
          value: "3",
        },
        null,
        {
          chips: [
            { person_email: "ada@example.com", start_index: 4, uri: null },
          ],
          format: null,
          formula: null,
          hyperlink: "https://example.com",
          note: null,
          validation: { condition: { type: "BOOLEAN" } },
          value: "Ask @",
        },
      ],
    ],
    sheet_id: 7,
    start_column: 1,
    start_row: 4,
    truncated: false,
  });
});

const overCap = {
  body: {
    sheets: [
      {
        data: [
          {
            rowData: [
              { values: [{ formattedValue: "a" }, { formattedValue: "b" }] },
              { values: [{ formattedValue: "c" }] },
            ],
            startRow: 9,
          },
        ],
        properties: { title: "It's" },
      },
    ],
  },
  status: 200,
};

test("cells over the cap keep whole rows, and the rest stays inside the range asked for", async () => {
  const { run } = withConnect(functions(2), overCap);
  const result = await run(
    call(getCells, { range: "'It''s'!A10:B20", spreadsheet_id: ID })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.rows.length, 1);
  assert.equal(result.success.rest_range, "'It''s'!A11:B20");
});

test("cells of a whole tab over the cap read on from the next row to the tab's end", async () => {
  const { run } = withConnect(functions(2), overCap);
  const result = await run(
    call(getCells, { range: "It's", spreadsheet_id: ID })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.rest_range, "'It''s'!A11:B");
});

test("a spreadsheet's structure comes back tab by tab in Google's own shapes", async () => {
  const { run, sent } = withConnect(functions(), {
    body: {
      properties: { autoRecalc: "ON_CHANGE", title: "Budget" },
      sheets: [
        {
          merges: [{ endColumnIndex: 2, endRowIndex: 1, startColumnIndex: 0 }],
          properties: {
            gridProperties: { frozenRowCount: 1 },
            title: "Sheet1",
          },
          protectedRanges: [{ description: "Totals", protectedRangeId: 5 }],
        },
      ],
      spreadsheetId: ID,
    },
    status: 200,
  });
  const result = await run(call(getStructure, { spreadsheet_id: ID }));
  assert.match(sent[0]?.query?.fields ?? "", /protectedRanges/u);
  assert.match(sent[0]?.query?.fields ?? "", /,developerMetadata,/u);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.properties, {
    autoRecalc: "ON_CHANGE",
    title: "Budget",
  });
  const [tab] = result.success.tabs;
  assert.equal(tab?.sheet_id, 0);
  assert.equal(tab?.title, "Sheet1");
  assert.equal(tab?.merges.length, 1);
  assert.equal(tab?.protected_ranges.length, 1);
  assert.equal(tab?.basic_filter, null);
  assert.deepEqual(tab?.charts, []);
});

test("what Google's API does not offer fails with NotOffered naming the route, and sends nothing", async () => {
  const { run, sent } = withConnect(functions(), { body: {}, status: 200 });
  const results = [
    await run(call(restoreVersion, { spreadsheet_id: ID, version_id: "12" })),
    await run(call(askGemini, { prompt: "Sum it up", spreadsheet_id: ID })),
  ];
  for (const result of results) {
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NotOffered,
      JSON.stringify(result)
    );
    assert.notEqual(result.failure.route, "");
  }
  assert.match(
    results[0]?._tag === "Failure" ? results[0].failure.message : "",
    /browser worker/u
  );
  assert.equal(sent.length, 0);
});

test("a range of 200,000 rows answers under the cap instead of crashing", async () => {
  const rows = 200_000;
  const cells = withConnect(functions(), {
    body: {
      sheets: [
        {
          data: [
            {
              rowData: Array.from({ length: rows }, (_, row) => ({
                values: [{ formattedValue: String(row) }],
              })),
            },
          ],
          properties: { title: "Big" },
        },
      ],
    },
    status: 200,
  });
  const read = await cells.run(
    call(getCells, { range: "Big", spreadsheet_id: ID })
  );
  assert.ok(read._tag === "Success", JSON.stringify(read).slice(0, 300));
  const kept = read.success.rows.length;
  assert.ok(kept > 0 && kept < 10_000);
  assert.equal(read.success.truncated, true);
  assert.equal(read.success.rest_range, `'Big'!A${kept + 1}:A`);
  const size = bytesOf(JSON.stringify(read.success));
  assert.ok(size <= MOST_BYTES);
  // A further row of these same cells would put the answer over the byte limit.
  assert.ok(
    size + bytesOf(JSON.stringify(read.success.rows.at(-1))) + 1 > MOST_BYTES
  );

  const values = withConnect(functions(), {
    body: {
      range: `Big!A1:A${rows}`,
      values: Array.from({ length: rows }, (_, row) => [row]),
    },
    status: 200,
  });
  const got = await values.run(
    call(getValues, { range: "Big", spreadsheet_id: ID })
  );
  assert.ok(got._tag === "Success", JSON.stringify(got).slice(0, 300));
  assert.equal(got.success.rows.length, 10_000);
  assert.equal(got.success.rest_range, `Big!A10001:A${rows}`);
});
