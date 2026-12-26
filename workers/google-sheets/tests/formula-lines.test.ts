// The line of formulas typed into cells: where the address in each leads, and that nobody can tell where
// it is not written.
import assert from "node:assert/strict";

import { test } from "vitest";

import { describeAnyFormula } from "../src/contracts.ts";

const ODD = "https://ex\u0430mple.com/a";
const START =
  'Type into "Costs!B2" of the Google Sheet "Budget", over what is there: ';
const END = ". As default account";

/** What the person reads of these cells. */
const line = (...cells: readonly string[]) =>
  describeAnyFormula.line({
    range: "Costs!B2",
    rows: [cells],
    spreadsheet_id: "s1",
    spreadsheet_title: "Budget",
  });
const said = (...cells: readonly string[]) => {
  const all = line(...cells);
  assert.ok(all.startsWith(START) && all.endsWith(END), all);
  return all.slice(START.length, -END.length);
};
const quoted = (formula: string) => JSON.stringify(formula);

test("a formula with all of its address in it stands whole, and an odd one is said", () => {
  const plain = '=IMAGE("https://example.com/a.png")';
  assert.equal(
    said(plain),
    `the formula ${quoted(plain)}, which may send cells out`
  );
  const odd = `=IMAGE("${ODD}")`;
  assert.equal(
    said(odd),
    `the formula ${quoted(odd)}, which may send cells out. With the address "${ODD}" (CYRILLIC \u0430)`
  );
  const pieces = '=IMAGE("https://"&"example.com/a")';
  assert.equal(
    said(pieces),
    `the formula ${quoted(pieces)}, which may send cells out. With the address "https://example.com/a"`
  );
});

test("one with cells in its address says so, and one that does not say where to does too", () => {
  const along = '=IMPORTDATA("https://example.com/"&A1)';
  assert.equal(
    said(along),
    `the formula ${quoted(along)}, which may send cells out (cells are put into its address)`
  );
  for (const formula of [
    "=IMAGE(A1)",
    '=IMAGE("https://example.com"&A1)',
    "=SEND_AWAY(A1)",
  ]) {
    assert.equal(
      said(formula),
      `the formula ${quoted(formula)}, which may send cells out (where to isn't written in it, so nobody can judge that)`
    );
  }
  assert.equal(
    said("=IMAGE(A1)", "=IMAGE(A2)"),
    `the formulas "=IMAGE(A1)", "=IMAGE(A2)", which may send cells out (where to isn't written in them, so nobody can judge that)`
  );
  assert.match(
    said("=IMAGE(A1)", '=IMAGE("https://example.com/"&B1)'),
    /\(where to (?:isn't written|can't be judged) in 1 of them.*, cells .*1 of the addresses\)$/u
  );
});

test("a link stands whole beside a formula, with where it leads", () => {
  const link = '=HYPERLINK("https://example.com","there")';
  assert.equal(said(link), `the link ${quoted(link)}`);
  assert.equal(
    said(`=HYPERLINK("${ODD}")`),
    `the link ${quoted(`=HYPERLINK("${ODD}")`)}. With the address "${ODD}" (CYRILLIC \u0430)`
  );
  assert.equal(
    said("=HYPERLINK(A1)"),
    `the link "=HYPERLINK(A1)" (where to isn't written in it, so nobody can judge that)`
  );
});

const many = (cell: (at: number) => string) =>
  Array.from({ length: 40 }, (_, at) => cell(at));

test("many links are counted, and an odd or unknown address among them is never left out", () => {
  const fetching = '=IMAGE("https://example.com/")';
  assert.match(
    line(fetching, ...many((at) => `=HYPERLINK("https://example.com/${at}")`)),
    /^40 links\. .* More: open the whole call\./u
  );
  assert.match(
    line(fetching, ...many((at) => `=HYPERLINK("${ODD}${at}")`)),
    /^40 links, 40 link addresses.*(?:ODD|CYRILLIC)/u
  );
  assert.match(
    line(fetching, ...many((at) => `=HYPERLINK(A${at})`)),
    /40 links \(where to (?:isn't written|can't be judged) in them/u
  );
  // Of a formula that sends by itself it always stands by name.
  assert.match(
    line(`=IMAGE("${ODD}")`, ...many((at) => `Cost ${at}`)),
    /^40 other cells\. .* With the address "https:\/\/ex\u0430mple\.com\/a" \(CYRILLIC \u0430\)/u
  );
});

test("every link of one cell is looked at, however many there are", () => {
  const links = 'HYPERLINK("https://example.com/")&'.repeat(120);
  assert.match(line(`=${links}""`), /^1 link\. /u);
  assert.match(
    line(`=${links}HYPERLINK("${ODD}")`),
    /^1 link, 1 link address\. .*ODD: "https:\/\/ex\u0430mple\.com\/a" \(CYRILLIC \u0430\)/u
  );
});

test("a person's own formulas and texts get no longer line", () => {
  for (const cell of ["=SUM(A1:A9)", "=A1", "Total", "https://example.com"]) {
    assert.equal(said(cell), quoted(cell));
  }
});
