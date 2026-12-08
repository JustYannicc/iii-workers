// The cell cap and the range of what it left out.
import assert from "node:assert/strict";
import { test } from "node:test";

import { cap, columnLetters, columnNumber, restOf } from "../src/cells.ts";

await test("whole rows are kept while they fit, and the rest is counted", () => {
  const rows = [
    ["a", "b"],
    ["c", "d"],
    ["e", "f"],
  ];
  assert.deepEqual(cap(rows, 5, true), {
    cells: 4,
    kept: rows.slice(0, 2),
    total: 6,
    truncated: true,
  });
  assert.equal(cap(rows, 6, true).truncated, false);
});

await test("the first row is kept even when it alone is over, unless another range came first", () => {
  assert.deepEqual(cap([["a", "b", "c"]], 2, true).kept, [["a", "b", "c"]]);
  assert.deepEqual(cap([["a", "b", "c"]], 2, false).kept, []);
  assert.equal(cap([], 0, false).truncated, false);
});

await test("columns count as Sheets letters them", () => {
  for (const [letters, number] of [
    ["A", 1],
    ["Z", 26],
    ["AA", 27],
    ["AZ", 52],
    ["ZZ", 702],
    ["AAA", 703],
  ] as const) {
    assert.equal(columnNumber(letters), number);
    assert.equal(columnLetters(number), letters);
  }
});

await test("the rest of a range starts after the rows or columns kept", () => {
  assert.equal(restOf("Sheet1!A1:D1000", "ROWS", 100), "Sheet1!A101:D1000");
  assert.equal(restOf("'My tab'!B2:AB9", "COLUMNS", 26), "'My tab'!AB2:AB9");
  assert.equal(restOf("'a!b'!A1:B2", "ROWS", 1), "'a!b'!A2:B2");
  assert.equal(restOf("Sheet1!A1:D2", "ROWS", 2), null);
  assert.equal(restOf("Sheet1!A1", "ROWS", 1), null);
  assert.equal(restOf("Sheet1!A:D", "ROWS", 1), null);
  // Nothing kept: all of it is left, however Google spelled it.
  assert.equal(restOf("Sheet1!K1", "ROWS", 0), "Sheet1!K1");
});
