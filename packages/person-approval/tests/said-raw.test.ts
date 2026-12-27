// `saidRaw` names each field whose value stands in a line as a call gave it, each text and each function it had
// no call for, and has nothing to say where every line writes its values out.
import assert from "node:assert/strict";

import { test } from "vitest";

import { saidRaw } from "../src/testing.ts";

const src = new URL("said-raw/src/", import.meta.url);
/** What a line that quotes by hand lets through: what nobody sees is written out for it. */
const byHand = (field: string) => [
  `${field}, a backslash as it was given`,
  `${field}, a quote as it was given`,
];

const FOUND = [
  "shop::by-hand: name, U+00A0 as in a text",
  "shop::by-hand: name, U+200D as in a text",
  ...byHand("shop::by-hand: name"),
  ...byHand("shop::forms: labels.group/project (its name)"),
  ...byHand("shop::forms: size"),
  ...byHand("shop::forms: which.mail"),
  "shop::loose: name, U+00A0 as in a text",
  "shop::loose: name, U+200D as in a text",
];

test("a value that stands as it was given is named: in any form, behind any word, a key, and a name said as a text", async () => {
  assert.deepEqual(await saidRaw({ src }), {
    problems: FOUND,
    unfilled: ["shop::rare: note"],
    untried: ["shop::picky"],
  });
});

test("a call given for a function is tried, and a field that is held needs none", async () => {
  const { problems, unfilled, untried } = await saidRaw({
    calls: {
      "shop::picky": [{ name: "shop one" }],
      "shop::rare": [{ note: "soon", to: "shop@example.com" }],
    },
    held: { "shop::by-hand name": "it is one of our own words" },
    src,
  });
  assert.deepEqual(problems, FOUND.slice(4));
  assert.deepEqual([unfilled, untried], [[], []]);
});

test("a call and a reason for what is not there are named", async () => {
  const { problems } = await saidRaw({
    calls: { "shop::gone": [{}] },
    held: { "shop::good name": "no reason any more" },
    src,
  });
  assert.deepEqual(
    problems.filter((problem) => !FOUND.includes(problem)),
    [
      "shop::gone has a call, and no describe function here",
      "shop::good name is held for nothing",
    ]
  );
});

test("a source without a describe function is no success", async () => {
  const { problems } = await saidRaw({
    src: new URL("../src/proofs/", import.meta.url),
  });
  assert.deepEqual(problems, ["no describe function is exported there"]);
});
