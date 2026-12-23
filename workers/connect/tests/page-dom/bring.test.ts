// @vitest-environment happy-dom
// A jump to a row scrolls the page's own column and nothing around it. A DOM without layout knows no
// places, so each box says where it is.
import assert from "node:assert/strict";

import { onTestFinished, test } from "vitest";

import { bring } from "../../ui/src/bring.ts";

const boxAt = (top: number, height: number) => {
  const box = document.createElement("div");
  box.getBoundingClientRect = () => new DOMRect(0, top, 400, height);
  return box;
};

const page = (rowTop: number, rowHeight = 100) => {
  // The console's box clips the page and never scrolls for a person.
  const console = boxAt(80, 820);
  const column = boxAt(120, 780);
  column.dataset.autofocus = "";
  const row = boxAt(rowTop, rowHeight);
  column.append(row);
  console.append(column);
  document.body.append(console);
  onTestFinished(() => {
    console.remove();
  });
  return { column, console, row };
};

test("a row further down comes to the middle of the page's column, and the console stays put", () => {
  const { column, console, row } = page(1500);
  bring(row, "center");
  assert.equal(column.scrollTop, 1500 - 120 - (780 - 100) / 2);
  assert.equal(console.scrollTop, 0);
});

test("a row taller than the column shows its top", () => {
  const { column, row } = page(1500, 2000);
  bring(row, "center");
  assert.equal(column.scrollTop, 1380);
});

test("the list comes to the top of the column", () => {
  const { column, console, row } = page(400);
  bring(row, "start");
  assert.equal(column.scrollTop, 280);
  assert.equal(console.scrollTop, 0);
});
