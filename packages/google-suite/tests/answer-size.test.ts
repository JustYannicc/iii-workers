// How much of a text fits into an answer, counted as it travels.
import assert from "node:assert/strict";

import { bytesOf, fitting } from "google-suite/answer-size";
import { test } from "vitest";

test.each([
  ["plain letters", "a".repeat(5000)],
  ["three bytes a character", "\u6F22".repeat(5000)],
  ["characters of two units", "\u{1F331}".repeat(5000)],
  ["characters written as six", "\u0001".repeat(5000)],
  ["one kind after the other", `${"a".repeat(3000)}${"\u6F22".repeat(3000)}`],
])(
  "%s: what is kept fits, is nearly all that would, and ends whole",
  (_, text) => {
    const end = fitting(text, text.length, 3000);
    const kept = text.slice(0, end);
    assert.ok(bytesOf(JSON.stringify(kept)) <= 3000);
    assert.ok(
      bytesOf(JSON.stringify(kept)) > 2700,
      String(bytesOf(JSON.stringify(kept)))
    );
    assert.ok(kept.isWellFormed());
  }
);

test("a text that fits is kept whole, and the count of characters holds too", () => {
  assert.equal(fitting("abc", 10, 100), 3);
  assert.equal(fitting("abc", 2, 100), 2);
  assert.equal(fitting("a\u{1F331}", 2, 100), 1);
  assert.equal(fitting("abc", -1, 100), 0);
  assert.equal(fitting("abc", 3, 0), 0);
  assert.equal(fitting("abc", 3, -50), 0);
});
