// Google's own examples of batches go through as they are, with ids and places filled in.
// https://developers.google.com/workspace/docs/api/how-tos/format-text
// https://developers.google.com/workspace/docs/api/how-tos/tables
import assert from "node:assert/strict";

import { Schema } from "effect";
import { defineFunction } from "iii-effect";
import { test } from "vitest";

import { batchUpdate } from "../src/contracts.ts";
import { asked } from "./approvals.ts";

/** The same function called without its input's types, as an agent calls it. */
const untyped = ({ id }: { readonly id: string }) =>
  defineFunction({
    description: "As the engine passes it on.",
    id,
    input: Schema.Unknown,
    output: Schema.Unknown,
  });

const BLUE = { color: { rgbColor: { blue: 1, green: 0, red: 0 } } };
const pt = (magnitude: number) => ({ magnitude, unit: "PT" });
const range = (startIndex: number, endIndex: number) => ({
  endIndex,
  startIndex,
  tabId: "t.0",
});
const table = { index: 2, tabId: "t.0" };
const width = (columnIndices: readonly number[], magnitude: number) => ({
  updateTableColumnProperties: {
    columnIndices,
    fields: "*",
    tableColumnProperties: { width: pt(magnitude), widthType: "FIXED_WIDTH" },
    tableStartLocation: table,
  },
});
const LOW_ROW = {
  updateTableRowStyle: {
    fields: "*",
    rowIndices: [3],
    tableRowStyle: { minRowHeight: pt(18) },
    tableStartLocation: table,
  },
};

const EXAMPLES = {
  "a font, its size and its color": {
    updateTextStyle: {
      fields: "foregroundColor,weightedFontFamily,fontSize",
      range: range(6, 10),
      textStyle: {
        fontSize: pt(14),
        foregroundColor: BLUE,
        weightedFontFamily: { fontFamily: "Times New Roman" },
      },
    },
  },
  "a heading with space around it": {
    updateParagraphStyle: {
      fields: "namedStyleType,spaceAbove,spaceBelow",
      paragraphStyle: {
        namedStyleType: "HEADING_1",
        spaceAbove: pt(10),
        spaceBelow: pt(10),
      },
      range: range(1, 10),
    },
  },
  "a line beside a paragraph": {
    updateParagraphStyle: {
      fields: "borderLeft",
      paragraphStyle: {
        borderLeft: {
          color: BLUE,
          dashStyle: "DASH",
          padding: pt(20),
          width: pt(15),
        },
      },
      range: range(10, 20),
    },
  },
  "a link": {
    updateTextStyle: {
      fields: "link",
      range: range(11, 15),
      textStyle: { link: { url: "www.example.com" } },
    },
  },
  "bold and italic": {
    updateTextStyle: {
      fields: "bold,italic",
      range: range(1, 5),
      textStyle: { bold: true, italic: true },
    },
  },
  "every column's width, with *": width([], 100),
  "one column's width, with *": width([0], 200),
};

for (const [what, request] of Object.entries(EXAMPLES)) {
  test(`${what} goes to Google unchanged`, async () => {
    const { changes, failure } = await asked(untyped(batchUpdate), {
      document_id: "doc1",
      requests: [request],
    });
    assert.deepEqual(
      changes.map(({ body }) => body),
      [{ requests: [request] }],
      String(failure)
    );
  });
}

test("a heading's look with empty styles resets all of it, so the call says it", async () => {
  const batch = {
    document_id: "doc1",
    requests: [
      {
        updateNamedStyle: {
          fields: "namedStyleType,textStyle,paragraphStyle",
          namedStyle: {
            namedStyleType: "HEADING_1",
            paragraphStyle: {},
            textStyle: {},
          },
        },
      },
    ],
  };
  const refused = await asked(untyped(batchUpdate), batch);
  assert.match(
    String(refused.failure),
    /updateNamedStyle\.textStyle, updateNamedStyle\.paragraphStyle would go back/u
  );
  assert.equal(refused.sent.length, 0);
  const said = await asked(untyped(batchUpdate), {
    ...batch,
    resets: ["updateNamedStyle.paragraphStyle", "updateNamedStyle.textStyle"],
  });
  assert.equal(said.changes.length, 1, String(said.failure));
});

test("a row's height with * resets the row's other settings, so the call says them", async () => {
  const batch = { document_id: "doc1", requests: [LOW_ROW] };
  const refused = await asked(untyped(batchUpdate), batch);
  assert.match(
    String(refused.failure),
    /updateTableRowStyle\.preventOverflow, updateTableRowStyle\.tableHeader would go back/u
  );
  assert.equal(refused.sent.length, 0);
  const said = await asked(untyped(batchUpdate), {
    ...batch,
    resets: [
      "updateTableRowStyle.preventOverflow",
      "updateTableRowStyle.tableHeader",
    ],
  });
  assert.deepEqual(said.changes[0]?.body, { requests: [LOW_ROW] });
});
