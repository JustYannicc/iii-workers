// Where the addresses in a formula lead, and whether the formula says that at all.
import assert from "node:assert/strict";

import { test } from "vitest";

import { addressesOf } from "../src/formula-addresses.ts";
import { LONGEST_FORMULA } from "../src/formulas.ts";

const goes = (formula: string) => addressesOf(formula)?.goes;
const toSay = (formula: string) => addressesOf(formula)?.toSay;

test.each([
  '=IMAGE("https://example.com/a.png")',
  '=image ( "https://example.com/a.png" ; 1 )',
  '=IMPORTHTML("https://example.com/","table",A1)',
  '=IMPORTRANGE("1abc_d-E","Costs!A1")',
  '=IMAGE("https://"&"example.com/a")',
  '=IMAGE(CONCATENATE("https://example.com","/a"))',
  '=IMAGE(("https://"&("example.com"))&"/x")',
  '=HYPERLINK("https://example.com","there")',
  '=HYPERLINK("#gid="&A1,"there")',
  '=AI("Sum",A1:A9)',
  '=IF(A1=1,IMAGE("https://example.com/"),IMAGE("https://example.org/"))',
  "=SUM(A1:A9)",
  "=A1",
])("its address is all written: %s", (formula) => {
  assert.equal(goes(formula), "written");
});

test.each([
  '=IMAGE("https://example.com/?x="&A1)',
  '=IMAGE("https://example.com/"&A1&"@example.org")',
  '=IMAGE(CONCATENATE("https://example.com/",A1))',
  '=IMAGE(CONCAT("https://","example.com/")&ENCODEURL(A1))',
  '=IMPORTXML("https://example.com/"&A1,"//a")',
  '=HYPERLINK("example.com/"&A1)',
  '=HYPERLINK("mailto:bo@example.com?subject="&A1,"there")',
  '=IF(A1=1,IMAGE("https://example.com/"),IMAGE("https://example.org/"&B1))',
])("its host is written and cells are put behind it: %s", (formula) => {
  assert.equal(goes(formula), "cells_along");
});

test.each([
  "=IMAGE(A1)",
  "=IMPORTDATA(Links!A1)",
  // What a cell puts there can still change the host: .example.org, @example.org.
  '=IMAGE("https://example.com"&A1)',
  '=IMAGE("https://example.com:80"&A1)',
  '=IMAGE("https://"&A1&".example.com/")',
  '=IMAGE("https:/"&A1)',
  '=IMAGE("https://"&"example.com\\"&A1)',
  '=IMAGE(IF(A1=1,"https://example.com/","https://example.org/"))',
  '=IMAGE(CONCATENATE("https://example.com/")&A1&(B1))+IMAGE(B1)',
  '=IMPORTRANGE("1abc"&A1,"A1")',
  '=LET(u,"https://example.com/",IMAGE(u))',
  '=IMAGE({"https://example.com/","https://example.org/"})',
  '=IMAGE(("https://example.com/")&("b")&INDIRECT("A1"))+IMAGE()',
  "=HYPERLINK(A1)",
  // A function nobody here knows, one handed over by its name, and what cannot be read.
  "=SEND_AWAY(A1)",
  '=BILD("https://example.com/")',
  "=MAP(A1:A3,IMAGE)",
  '=IMAGE\uFF08"https://example.com/"\uFF09',
  '=IMAGE("https://example.com/',
  `=IMAGE("https://example.com/")&"${"a".repeat(LONGEST_FORMULA)}"`,
  `=${"IMAGE(".repeat(30)}"https://example.com/"${")".repeat(30)}`,
  // A second scheme behind the first: the host is still to come.
  '=IMAGE("url:https://"&A1)',
])("where it goes is not written: %s", (formula) => {
  assert.equal(goes(formula), "unknown");
});

test("what is no formula has no address", () => {
  for (const cell of ["", "https://example.com", "'=IMAGE(A1)", "-5"]) {
    assert.equal(addressesOf(cell), undefined, cell);
  }
});

test("only a formula that calls HYPERLINK has a link", () => {
  for (const [formula, isLink] of [
    ['=HYPERLINK("https://example.com")', true],
    ['=IF(A1,HYPERLINK("https://example.com"),"")', true],
    ['="HYPERLINK(1)"', false],
    ['=IMAGE("https://example.com/")', false],
  ] as const) {
    assert.equal(addressesOf(formula)?.isLink, isLink, formula);
  }
});

test("an address is said beside its formula when it is odd or does not stand there as it is", () => {
  const odd = "https://ex\u0430mple.com/a";
  for (const formula of [
    `=IMAGE("${odd}")`,
    `=HYPERLINK("${odd}")`,
    `=IMAGE("https://"&"ex\u0430mple.com/a")`,
    `=LET(u,"${odd}",IMAGE(u))`,
    `=BILD("${odd}")`,
    `=IMAGE("https://example.com/")&"${odd}"`,
  ]) {
    assert.deepEqual(toSay(formula), [odd], formula);
  }
  // One that begins like another is one of its own.
  assert.deepEqual(
    toSay(
      '=IMAGE("https://ada@example.com")&IMAGE("https://ada@example.com/x")'
    )?.toSorted(),
    ["https://ada@example.com", "https://ada@example.com/x"]
  );
  assert.deepEqual(toSay(`=HYPERLINK("ex\u0430mple.com/@ada")`), [
    "http://ex\u0430mple.com/@ada",
  ]);
  assert.deepEqual(toSay('=HYPERLINK("example.com/@ada/video/1")'), []);
  assert.deepEqual(toSay('=IMAGE("https://ex\u0430mple.com/?x="&A1)'), [
    "https://ex\u0430mple.com/?x=",
  ]);
  assert.deepEqual(toSay('=IMAGE("https://"&"example.com/a")'), [
    "https://example.com/a",
  ]);
  for (const formula of [
    '=IMAGE("https://example.com/a.png")',
    '=IMAGE("https://example.com/"&"a.png")',
    '=IMAGE("https://"&A1)',
    '=HYPERLINK("#gid=0")',
    `=HYPERLINK("#gid=0"&"&range='a@b'!A1")`,
    '=IMPORTRANGE("1abc_d-E","A1")',
  ]) {
    assert.deepEqual(toSay(formula), [], formula);
  }
});

test.each([
  ["quotes", `="${'""'.repeat(3990)}"`],
  ["brackets", `=${"(".repeat(7900)}`],
  ["calls", `=${"IMAGE(".repeat(1300)}`],
  ["links", `=${'HYPERLINK("a.b")&'.repeat(450)}""`],
  ["calls one in the other", `=${'IMAGE("a"&'.repeat(700)}1${")".repeat(700)}`],
  ["texts put together", `=IMAGE(${'"a"&'.repeat(1900)}"a")`],
  ["groups", `=IMAGE(${"(".repeat(3900)}"a"${")".repeat(3900)})`],
])("a long formula is read in no time: %s", (_what, formula) => {
  const from = performance.now();
  addressesOf(formula);
  assert.ok(performance.now() - from < 1000);
});
