// The replacement rule as the README states it. Every case here is one a port to another
// device must answer the same way.
import assert from "node:assert/strict";

import { test } from "vitest";

import { applyReplacements, wordsFound } from "../src/replace.ts";

const RULES = [
  { from: "signal box", to: "Signalbox" },
  { from: "signal", to: "Signal" },
  { from: "t three", to: "T3" },
  { from: "don", to: "Don" },
];

test("matches whole words in any case, and reports each span in the input", () => {
  const replaced = applyReplacements("I opened SIGNAL BOX on t Three.", RULES);
  assert.equal(replaced.text, "I opened Signalbox on T3.");
  assert.deepEqual(replaced.corrections, [
    { from: "SIGNAL BOX", span: [9, 19], to: "Signalbox" },
    { from: "t Three", span: [23, 30], to: "T3" },
  ]);
});

test("the longest phrase wins where several start at one place", () => {
  assert.equal(
    applyReplacements("signal box and signal", RULES).text,
    "Signalbox and Signal"
  );
  // "signal box" (10) is tried before "t three" (7), "signal" (6) and "don" (3).
  assert.equal(applyReplacements("signal box", RULES).text, "Signalbox");
});

test("several words match across any whitespace", () => {
  assert.equal(applyReplacements("signal\n  box", RULES).text, "Signalbox");
});

test("never inside a word: apostrophes, digits and letters on either side hold it out", () => {
  const text = "don't signals xsignal signal2 Don.";
  const replaced = applyReplacements(text, RULES);
  assert.equal(replaced.text, text);
  assert.deepEqual(replaced.corrections, []);
});

test("punctuation around a match is no part of a word, and phrases with symbols match literally", () => {
  assert.equal(
    applyReplacements("(signal), x+y!", [...RULES, { from: "x+y", to: "XY" }])
      .text,
    "(Signal), XY!"
  );
});

test("text that is already the word is left alone and not reported", () => {
  const replaced = applyReplacements("Signal", [
    { from: "signal", to: "Signal" },
  ]);
  assert.deepEqual(replaced.corrections, []);
});

test("spans count UTF-16 code units, as JavaScript, Swift's utf16 and Kotlin do", () => {
  const replaced = applyReplacements("🎙 signal", RULES);
  assert.deepEqual(replaced.corrections[0]?.span, [3, 9]);
});

test("letters beyond ASCII are letters, and their case is ignored", () => {
  const rules = [{ from: "über", to: "Über" }];
  assert.equal(applyReplacements("ÜBER überall", rules).text, "Über überall");
});

test("finds the words a text holds, once each, in their own spelling", () => {
  assert.deepEqual(
    wordsFound("signalbox, T3 and SIGNALBOX", [
      "Signalbox",
      "T3",
      "Narrateify",
    ]),
    ["Signalbox", "T3"]
  );
});

test("the same phrase on two words: the word first in code-unit order wins, whatever the order given", () => {
  const rules = [
    { from: "Sig  Box", to: "Signalbox" },
    { from: "sig box", to: "Sigbox" },
  ];
  assert.equal(applyReplacements("sig box", rules).text, "Sigbox");
  assert.equal(applyReplacements("sig box", rules.toReversed()).text, "Sigbox");
});

test("a match left alone still takes its span", () => {
  const rules = [
    { from: "signal box", to: "Signal Box" },
    { from: "box set", to: "Boxset" },
  ];
  assert.deepEqual(applyReplacements("Signal Box set", rules).corrections, []);
});

test("whitespace between a phrase's words is exactly the listed set", () => {
  assert.equal(applyReplacements("signal\u00A0box", RULES).text, "Signalbox");
  // NEL and the zero-width space are not in it.
  assert.equal(
    applyReplacements("signal\u0085box", RULES).text,
    "Signal\u0085box"
  );
  assert.equal(
    applyReplacements("signal\u200Bbox", RULES).text,
    "Signal\u200Bbox"
  );
});

test("nothing is normalised: a decomposed spelling does not match a composed rule", () => {
  const rules = [{ from: "caf\u00E9", to: "Café" }];
  assert.equal(applyReplacements("cafe\u0301", rules).text, "cafe\u0301");
  assert.equal(applyReplacements("CAF\u00C9", rules).text, "Café");
});

test("numbers of any script are word characters", () => {
  assert.equal(applyReplacements("\u0663signal", RULES).text, "\u0663signal");
});

test("tens of thousands of phrases scan in well under a second", () => {
  const rules = Array.from({ length: 30_000 }, (_, index) => ({
    from: `phrase number ${index}`,
    to: `P${index}`,
  }));
  const text = "here phrase number 29999 and phrase number 7 ".repeat(20);
  const started = performance.now();
  const replaced = applyReplacements(text, rules);
  assert.equal(replaced.corrections.length, 40);
  // A wide margin for a loaded machine: what it guards against took minutes.
  assert.ok(performance.now() - started < 10_000);
});

test("each code point folds on its own: Greek final sigma and capital sigma are one letter", () => {
  const rules = [{ from: "οδοσ", to: "Οδός" }];
  assert.equal(applyReplacements("ΟΔΟΣ and οδος", rules).text, "Οδός and Οδός");
});

test("a letter that lowercases to two code units matches itself", () => {
  const rules = [{ from: "İstanbul", to: "Istanbul" }];
  assert.equal(applyReplacements("İSTANBUL", rules).text, "Istanbul");
});

test("a phrase with a lone surrogate is no rule", () => {
  const rules = [{ from: "\uDC00", to: "X" }];
  assert.equal(applyReplacements("\uD83C\uDC00", rules).text, "\uD83C\uDC00");
});

test("long words and many phrases sharing a first word stay fast", () => {
  const long = [{ from: "x".repeat(100), to: "X" }];
  const shared = Array.from({ length: 10_000 }, (_, index) => ({
    from: `the cat${index}`,
    to: `C${index}`,
  }));
  const started = performance.now();
  applyReplacements(".".repeat(100_000), long);
  applyReplacements("the cat ".repeat(2000), shared);
  // A wide margin for a loaded machine: what it guards against took minutes.
  assert.ok(performance.now() - started < 10_000);
});
