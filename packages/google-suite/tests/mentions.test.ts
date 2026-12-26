// The addresses a text names, and the texts in which one could be missed.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { shown } from "person-approval/line";
import { test } from "vitest";

import { allNamed, naming } from "../src/mentions.ts";

/** What the line says of them. */
const said = (text: string) => shown(naming(text));
const takes = Schema.is(Schema.String.check(allNamed));

test("each address is named whole and once", () => {
  assert.equal(said("nobody"), "");
  assert.equal(
    said("+ada@example.com and bo.b@example.org. ada@example.com"),
    ', naming "+ada@example.com", "bo.b@example.org", "ada@example.com"'
  );
  assert.equal(
    said("+ada@example.com+bob@example.org"),
    ', naming "+ada@example.com", "+bob@example.org"'
  );
});

test.each([
  "ada@localhost",
  '"a b"@example.com',
  "ada＠example.com",
  "ada@ex\u200Bample.com",
  "ada@münchen.example",
  // Each of these begins as another address.
  "ada@mail.münchen.example",
  "ada@a.b.münchen.example",
  "ada@example.cóm",
  "ada@example.com\u200Bx",
  "ada@example.com。au",
  "ada@example.com_x",
  "ada@example.com…",
  "ada@\uFEFFexample.com",
  "ada\uFEFF@example.com",
  "ada\u200B@example.com",
  "ada@\u2060 example.com",
  "ada@example.com\uFEFFx",
  "a\uFEFFda@example.com",
  "a\u200Dda@example.com",
  "ada@example.com-bob@example.org",
  "ada@example.-com",
])("a text in which an address could be missed is refused: %s", (text) => {
  assert.equal(takes(text), false);
});

test("what a sentence puts behind an address is none of it", () => {
  for (const end of [
    "",
    " ",
    ".",
    "...",
    "-",
    ",",
    ";",
    ")",
    "!",
    "?",
    "/",
    "'",
    "\n",
    "\u00A0",
  ]) {
    const text = `<ada@example.com${end}`;
    assert.equal(takes(text), true, JSON.stringify(end));
    assert.equal(said(text), ', naming "ada@example.com"');
  }
});

test("a curly quote or a long dash ends an address, and is none of the next one", () => {
  for (const mark of "’‘“”„‚«»–—") {
    for (const text of [
      `ada@example.com${mark}`,
      `ada@example.com${mark}s plan`,
      `${mark}ada@example.com${mark}`,
      `${mark}${mark}ada@example.com. `,
    ]) {
      assert.equal(takes(text), true, text);
      assert.equal(said(text), ', naming "ada@example.com"', text);
    }
    const both = `ada@example.com${mark}bob@example.org`;
    assert.equal(
      said(both),
      ', naming "ada@example.com", "bob@example.org"',
      both
    );
    // Inside a name it stays: a shorter one would be somebody else's.
    const sign = mark
      .codePointAt(0)
      ?.toString(16)
      .toUpperCase()
      .padStart(4, "0");
    assert.equal(
      said(`o${mark}ada@example.com`),
      `, naming "o${mark}ada@example.com" (ODD SIGN U+${sign})`
    );
    for (const text of [`${mark}@example.com`, `ada@${mark}example.com`]) {
      assert.equal(takes(text), false, text);
    }
  }
});

test("a sign with a space on one side names nobody", () => {
  for (const text of ["meet @ 5", "@ada look", "mail me @", "a.b", "@", ""]) {
    assert.equal(takes(text), true, text);
    assert.equal(said(text), "");
  }
});

// Read again from each of its characters, a text this long would take minutes.
test.each([
  ["a", true],
  ["a@", false],
  ["@", false],
  ["a-", true],
  ["\uFEFF", true],
])("a long text without a space is read once: %j", (part, taken) => {
  assert.equal(takes(part.repeat(500_000)), taken);
  assert.equal(takes(`ada@${part.repeat(500_000)}`), false);
});

test("what is odd about an address stands behind it, also before its @", () => {
  assert.equal(
    // check-public: allow-next-line example.com with another letter, nobody's address
    said("+\u0430da@example.com and bo@xn--exmple-4nf.com"),
    // check-public: allow-next-line the same two as the line says them
    ', naming "+\u0430da@example.com" (CYRILLIC \u0430), "bo@xn--exmple-4nf.com" (READS AS "ex\u0430mple.com", CYRILLIC \u0430)'
  );
});
