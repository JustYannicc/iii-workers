import assert from "node:assert/strict";

import { test } from "vitest";

import { isSameReset, isSameWindow } from "../src/same-reset.ts";

const at = (seconds: number) =>
  new Date(Date.UTC(2026, 11, 15, 12) + seconds * 1000).toISOString();

test("resets up to five minutes apart, either way, are one, and later ones are not", () => {
  for (const [seconds, isSame] of [
    [1, true],
    [300, true],
    [301, false],
    [5 * 3600, false],
  ] as const) {
    assert.equal(isSameReset(at(0), at(seconds)), isSame);
    assert.equal(isSameReset(at(seconds), at(0)), isSame);
  }
});

test("a reading without a reset is only like another without one", () => {
  const none = undefined;
  assert.equal(isSameWindow(none, none), true);
  assert.equal(isSameWindow(at(0), none), false);
  assert.equal(isSameReset(none, none), false);
});
