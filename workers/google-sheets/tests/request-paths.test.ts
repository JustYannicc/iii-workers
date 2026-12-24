// Where each function whose path is a template sends its request, as connect fills the template:
// the exact method, path and query, through connect's stand-in. A range is one segment, encoded
// as encodeURIComponent encodes it: a tab's `/` is `%2F`, `:` is `%3A`, `!` and `'` stay.
import assert from "node:assert/strict";

import { wentTo, withConnect } from "connect/testing";
import type { Sent } from "connect/testing";
import type { Effect } from "effect";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import {
  addTab,
  appendValues,
  batchClearValues,
  batchClearValuesByDataFilter,
  batchGetValues,
  batchGetValuesByDataFilter,
  batchUpdateSpreadsheet,
  batchUpdateValues,
  batchUpdateValuesByDataFilter,
  clearValues,
  copyTab,
  deleteTab,
  getCells,
  getDeveloperMetadata,
  getSpreadsheet,
  getSpreadsheetByDataFilter,
  getStructure,
  getValues,
  readSpreadsheet,
  renameTab,
  searchDeveloperMetadata,
  updateValues,
} from "../src/contracts.ts";
import { functions, ID } from "./harness.ts";

// A tab named with a space and a slash, quoted as A1 notation wants it.
const DRAFT = "'Q3 plan/draft'!A1:B2";
const DRAFT_SENT = "'Q3%20plan%2Fdraft'!A1%3AB2";
// A tab named with a space, unquoted.
const PLAN = "Q3 plan!A1:B2";
const PLAN_SENT = "Q3%20plan!A1%3AB2";
// A named range or tab name with `+`, `@` and dots.
const NAMED = "a.b+c@example.com";
const NAMED_SENT = "a.b%2Bc%40example.com";

const BASE = `/v4/spreadsheets/${ID}`;
// What a change of the tabs looks at first.
/** The metadata that goes with a tab. */
const SEARCH = `POST ${BASE}/developerMetadata:search`;
const LOOK = `GET ${BASE}?includeGridData=false`;
const FILTERS = [{ a1_range: DRAFT }];

// Google, answering a spreadsheet's values for a values path and the spreadsheet otherwise, so a
// function that asks twice gets to its second request.
const google = ({ path }: Sent) => ({
  body: path.includes("/values/")
    ? { majorDimension: "ROWS", range: "Sheet1!A1:B2", values: [["a"]] }
    : { properties: { title: "Budget" }, sheets: [], spreadsheetId: ID },
  status: 200,
});

type Case = readonly [
  name: string,
  effect: Effect.Effect<unknown, unknown, IIIWorker>,
  expected: readonly string[],
];

const cases: readonly Case[] = [
  [
    "getting a spreadsheet",
    call(getSpreadsheet, { account: "work", spreadsheet_id: ID }),
    [`GET ${BASE}?includeGridData=false`],
  ],
  [
    "reading a spreadsheet and a range of a tab with a slash",
    call(readSpreadsheet, {
      account: "work",
      range: DRAFT,
      spreadsheet_id: ID,
    }),
    [`GET ${BASE}?includeGridData=false`, `GET ${BASE}/values/${DRAFT_SENT}`],
  ],
  [
    "reading a spreadsheet without a range",
    call(readSpreadsheet, { account: "work", spreadsheet_id: ID }),
    [`GET ${BASE}?includeGridData=false`],
  ],
  [
    "getting a spreadsheet by data filter",
    call(getSpreadsheetByDataFilter, {
      account: "work",
      data_filters: FILTERS,
      spreadsheet_id: ID,
    }),
    [`POST ${BASE}:getByDataFilter`],
  ],
  [
    "getting a spreadsheet's structure",
    call(getStructure, { account: "work", spreadsheet_id: ID }),
    [`GET ${BASE}?includeGridData=false`],
  ],
  [
    "getting the cells of a range, which goes in the query",
    call(getCells, { account: "work", range: DRAFT, spreadsheet_id: ID }),
    [`GET ${BASE}?includeGridData=true&ranges=%27Q3+plan%2Fdraft%27%21A1%3AB2`],
  ],
  [
    "updating a spreadsheet in a batch",
    call(batchUpdateSpreadsheet, {
      account: "work",
      requests: [{ deleteSheet: { sheetId: 1 } }],
      spreadsheet_id: ID,
    }),
    [LOOK, SEARCH, `POST ${BASE}:batchUpdate`],
  ],
  [
    "adding a tab",
    call(addTab, {
      account: "work",
      spreadsheet_id: ID,
      title: "Q3 plan/draft",
    }),
    [`POST ${BASE}:batchUpdate`],
  ],
  [
    "renaming a tab",
    call(renameTab, {
      account: "work",
      sheet_id: 7,
      spreadsheet_id: ID,
      title: "Q3 plan/draft",
    }),
    [LOOK, `POST ${BASE}:batchUpdate`],
  ],
  [
    "deleting a tab",
    call(deleteTab, { account: "work", sheet_id: 7, spreadsheet_id: ID }),
    [LOOK, SEARCH, `POST ${BASE}:batchUpdate`],
  ],
  [
    "copying the first tab",
    call(copyTab, {
      account: "work",
      sheet_id: 0,
      spreadsheet_id: ID,
    }),
    [LOOK, `POST ${BASE}/sheets/0:copyTo`],
  ],
  [
    "copying the tab with the largest id",
    call(copyTab, {
      account: "work",
      sheet_id: 2_147_483_647,
      spreadsheet_id: ID,
    }),
    [LOOK, `POST ${BASE}/sheets/2147483647:copyTo`],
  ],
  [
    "getting the values of a range of a tab with a slash",
    call(getValues, { account: "work", range: DRAFT, spreadsheet_id: ID }),
    [`GET ${BASE}/values/${DRAFT_SENT}`],
  ],
  [
    "getting the values of a named range with + and @",
    call(getValues, { account: "work", range: NAMED, spreadsheet_id: ID }),
    [`GET ${BASE}/values/${NAMED_SENT}`],
  ],
  [
    "getting the values of several ranges",
    call(batchGetValues, {
      account: "work",
      ranges: [DRAFT, PLAN],
      spreadsheet_id: ID,
    }),
    [`POST ${BASE}/values:batchGetByDataFilter`],
  ],
  [
    "getting values by data filter",
    call(batchGetValuesByDataFilter, {
      account: "work",
      data_filters: FILTERS,
      spreadsheet_id: ID,
    }),
    [`POST ${BASE}/values:batchGetByDataFilter`],
  ],
  [
    "updating the values of a range of a tab with a space",
    call(updateValues, {
      account: "work",
      range: PLAN,
      rows: [["a"]],
      spreadsheet_id: ID,
    }),
    [`PUT ${BASE}/values/${PLAN_SENT}?valueInputOption=RAW`],
  ],
  [
    "updating the values of several ranges",
    call(batchUpdateValues, {
      account: "work",
      data: [{ range: DRAFT, rows: [["a"]] }],
      spreadsheet_id: ID,
    }),
    [`POST ${BASE}/values:batchUpdate`],
  ],
  [
    "updating values by data filter",
    call(batchUpdateValuesByDataFilter, {
      account: "work",
      data: [{ data_filter: { a1_range: DRAFT }, rows: [["a"]] }],
      spreadsheet_id: ID,
    }),
    [`POST ${BASE}/values:batchUpdateByDataFilter`],
  ],
  [
    "appending rows to a tab with a slash",
    call(appendValues, {
      account: "work",
      range: DRAFT,
      rows: [["a"]],
      spreadsheet_id: ID,
    }),
    [
      `POST ${BASE}/values/${DRAFT_SENT}:append?insertDataOption=INSERT_ROWS&valueInputOption=RAW`,
    ],
  ],
  [
    "clearing a named range with + and @",
    call(clearValues, { account: "work", range: NAMED, spreadsheet_id: ID }),
    [`POST ${BASE}/values/${NAMED_SENT}:clear`],
  ],
  [
    "clearing several ranges",
    call(batchClearValues, {
      account: "work",
      ranges: [DRAFT, PLAN],
      spreadsheet_id: ID,
    }),
    [`POST ${BASE}/values:batchClear`],
  ],
  [
    "clearing values by data filter",
    call(batchClearValuesByDataFilter, {
      account: "work",
      data_filters: FILTERS,
      spreadsheet_id: ID,
    }),
    [`POST ${BASE}/values:batchClearByDataFilter`],
  ],
  [
    "getting developer metadata by its id",
    call(getDeveloperMetadata, {
      account: "work",
      metadata_id: 0,
      spreadsheet_id: ID,
    }),
    [`GET ${BASE}/developerMetadata/0`],
  ],
  [
    "searching developer metadata",
    call(searchDeveloperMetadata, {
      account: "work",
      data_filters: FILTERS,
      spreadsheet_id: ID,
    }),
    [`POST ${BASE}/developerMetadata:search`],
  ],
];

// Google's fields mask is a long query value that holds nothing from the input, so each line
// leaves it out and shows the path and the rest of the query.
const withoutFields = ({ query, ...rest }: Sent): Sent => {
  const { fields: _fields, ...kept } = query ?? {};
  return { ...rest, query: kept };
};

for (const [name, effect, expected] of cases) {
  test(`${name} sends ${expected.join(", ")}`, async () => {
    const { run, sent } = withConnect(functions(), google);
    await run(effect);
    assert.deepEqual(sent.map(withoutFields).map(wentTo), expected);
  });
}
