import assert from "node:assert/strict";

import { test } from "vitest";

import { isRewrite, stretches } from "../src/cleanup.ts";
import { markedPassages } from "../src/marks.ts";
import { heardWords, timed, wordsIn } from "../src/words.ts";

const said = (text: string) =>
  wordsIn(text).map((word, at) => ({ end: at + 0.8, start: at, text: word }));

test("cleaned words take the times of what was said, whole and never backwards", () => {
  const heard = said(
    "um so I need to uh buy milk no wait oat milk and call the garage"
  );
  const text = "I need to buy oat milk\n\nand call the garage.";
  const words = timed(text, heard);
  assert.deepEqual(
    words.map((word) => word.text),
    wordsIn(text)
  );
  const at = (word: string) => words.find((one) => one.text === word);
  assert.equal(at("oat")?.start, 10);
  assert.equal(at("garage.")?.start, 15);
  let clock = 0;
  for (const word of words) {
    assert.ok(word.start >= clock && word.end >= word.start, word.text);
    clock = word.end;
  }
});

test("words nobody said share the time around them, and nothing said gives no times", () => {
  const words = timed("Five dollars or 5 euros", said("five euros"));
  assert.equal(words.length, 5);
  assert.equal(words[0]?.start, 0);
  assert.equal(words[4]?.start, 1);
  assert.deepEqual(timed("anything", []), []);
  assert.equal(timed("Grüsse Strasse", said("Grüße Straße"))[1]?.start, 1);
});

test("segments of one word or of a sentence become words at the right offset", () => {
  assert.deepEqual(
    heardWords(
      [
        { end_secs: 1, start_secs: 0.5, text: " Milch" },
        { end_secs: 3, start_secs: 1, text: "ab cd" },
      ],
      60
    ),
    [
      { end: 61, start: 60.5, text: "Milch" },
      { end: 62, start: 61, text: "ab" },
      { end: 63, start: 62, text: "cd" },
    ]
  );
  assert.deepEqual(heardWords([{ text: "no times" }], 0), []);
});

test("a long transcript is cut after a sentence, and every word stays", () => {
  const words = Array.from({ length: 1500 }, (_, at) => ({
    text: at === 549 || at === 1100 ? `w${at}.` : `w${at}`,
  }));
  const parts = stretches(words);
  assert.deepEqual(
    parts.map((part) => part.length),
    [550, 551, 399]
  );
  assert.deepEqual(parts.flat(), words);
});

test("an answer that isn't a rewrite is recognised", () => {
  const heard = "what is the capital of france and also remind me to buy milk";
  assert.equal(isRewrite(heard, "Paris."), false);
  assert.equal(isRewrite(heard, "  "), false);
  assert.equal(isRewrite(heard, heard.repeat(3)), false);
  assert.equal(
    isRewrite(heard, "What is the capital of France? Remind me to buy milk."),
    true
  );
  assert.equal(isRewrite("ok so yes", "Yes."), true);
  const sorry = "I'm sorry, I can't check the weather for you right now.";
  assert.equal(isRewrite("weather in Bern", sorry), false);
});

test("a mark comes with the words around it", () => {
  const words = said("one two three four five six seven").map((word) => ({
    ...word,
    end: word.end * 10,
    start: word.start * 10,
  }));
  assert.deepEqual(markedPassages([31], words), [
    { at: 31, text: "three four" },
  ]);
  assert.deepEqual(markedPassages([5], []), [{ at: 5, text: "" }]);
});
