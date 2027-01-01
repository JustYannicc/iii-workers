import assert from "node:assert/strict";

import { test } from "vitest";

import { displayTitle, isOwnTitle, MAX_TITLE_CONTEXT } from "../src/history.ts";
import {
  InvalidCaptureTitle,
  sanitizeTitle,
  validateTitleContext,
} from "../src/titles.ts";

test("title sanitization strips formatting and folds whitespace", () => {
  assert.equal(sanitizeTitle("  “Bike chain repair”\n"), "Bike chain repair");
  assert.equal(sanitizeTitle("  # Rédiger un résumé.  "), "Rédiger un résumé");
});

test("title sanitization accepts non-Latin scripts and a genuinely short subject", () => {
  assert.equal(sanitizeTitle("自転車の修理"), "自転車の修理");
  assert.equal(sanitizeTitle("Milk"), "Milk");
});

test("title sanitization rejects empty answers and markup", () => {
  for (const candidate of [
    " \n ",
    "<img src=x>",
    "[link](https://example.com)",
    "javaScript :example",
  ]) {
    assert.throws(() => sanitizeTitle(candidate), InvalidCaptureTitle);
  }
});

test("title context is trimmed and rejected over the agreed bound", () => {
  assert.equal(MAX_TITLE_CONTEXT, 600);
  assert.equal(
    validateTitleContext(" Repair the bike chain "),
    "Repair the bike chain"
  );
  const full = "x".repeat(MAX_TITLE_CONTEXT);
  assert.equal(validateTitleContext(full), full);
  assert.throws(() => validateTitleContext(" \n "), InvalidCaptureTitle);
  assert.throws(
    () => validateTitleContext("x".repeat(MAX_TITLE_CONTEXT + 1)),
    InvalidCaptureTitle
  );
});

test("long answers clip once at a word or Unicode boundary and controls disappear", () => {
  assert.equal(
    sanitizeTitle("Steuererklärung für das Jahr 2025 vorbereiten"),
    "Steuererklärung für das Jahr 2025"
  );
  assert.equal(
    sanitizeTitle("one two three four five six seven eight nine"),
    "one two three four five six seven eight"
  );
  assert.equal(sanitizeTitle(`${"x".repeat(38)}🧩end`), "x".repeat(38));
  assert.equal(sanitizeTitle("Bike\u0000trip\u202Eplan"), "Bike trip plan");
});

test("generated and fallback titles keep complete flags, families and combining marks", () => {
  const flag = "🇨🇭";
  const family = "👨‍👩‍👧‍👦";
  const accent = "q\u0301";

  assert.equal(sanitizeTitle(`${"x".repeat(37)}${flag} rest`), "x".repeat(37));
  assert.equal(
    sanitizeTitle(`${"x".repeat(28)}${family}`),
    `${"x".repeat(28)}${family}`
  );
  assert.equal(sanitizeTitle(`${"x".repeat(38)}${accent}`), "x".repeat(38));

  assert.equal(
    displayTitle(`${"x".repeat(37)}${flag}`, ""),
    `${"x".repeat(37)}…`
  );
  assert.equal(
    displayTitle(`${"x".repeat(28)}${family} rest`, ""),
    `${"x".repeat(28)}…`
  );
});

test("a note that fits in a title whole is its own title", () => {
  const fits = "x".repeat(39);
  assert.equal(isOwnTitle(` ${fits}\n`), true);
  assert.equal(displayTitle(fits, ""), fits);
  assert.equal(isOwnTitle(`${fits}x`), false);
  assert.equal(isOwnTitle("Two\nlines"), false);
});
