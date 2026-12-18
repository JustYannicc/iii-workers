// @vitest-environment happy-dom
// Whether the page's pane is shown, for a browser without checkVisibility: the root's own
// visibility, which it inherits, and display on it and every ancestor.
import assert from "node:assert/strict";

import { onTestFinished, test } from "vitest";

import { shownByStyle } from "../../ui/src/pane-visible.ts";

/** A root two levels inside a pane, in the document. */
const pane = () => {
  const outer = document.createElement("div");
  const inner = document.createElement("div");
  const root = document.createElement("div");
  inner.append(root);
  outer.append(inner);
  document.body.append(outer);
  onTestFinished(() => {
    outer.remove();
  });
  return { outer, root };
};

test("a root shown by its styles is shown", () => {
  const { root } = pane();
  assert.equal(shownByStyle(root), true);
});

test("a root inside a hidden tab, visibility hidden above it, is not shown", () => {
  const { outer, root } = pane();
  outer.style.visibility = "hidden";
  assert.equal(shownByStyle(root), false);
});

test("a root inside an ancestor with display none is not shown", () => {
  const { outer, root } = pane();
  outer.style.display = "none";
  assert.equal(shownByStyle(root), false);
});
