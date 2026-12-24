import assert from "node:assert/strict";

import { test } from "vitest";

import { extensionOf } from "../src/extension.ts";
import { checkWords, withTag, wordsOf } from "../src/words.ts";

test("names the file by the type the router answered", () => {
  assert.equal(extensionOf("audio/mpeg"), "mp3");
  assert.equal(extensionOf("audio/ogg; codecs=opus"), "ogg");
  assert.equal(extensionOf("audio/wav"), "wav");
});

test("the words of a clip leave its audio tags out", () => {
  assert.deepEqual(wordsOf("[monotone] Hello,  there [sighs deeply] friend."), [
    "Hello,",
    "there",
    "friend.",
  ]);
});

test("word times are kept only when they are the clip's words, in the input's spelling", () => {
  const given = [
    { end: 0.4, start: 0, text: "hello" },
    { end: 0.6, start: 0.5, text: "[monotone]" },
    { end: 0.9, start: 0.6, text: "world" },
  ];
  assert.deepEqual(checkWords("[monotone] Hello world!", given, 1), {
    ok: true,
    words: [
      { end: 0.4, start: 0, text: "Hello" },
      { end: 0.9, start: 0.6, text: "world!" },
    ],
  });
  const short = checkWords("Hello big world", given, 1);
  assert.equal(short.ok, false);
  assert.equal(checkWords("Hello", undefined, 1).ok, false);
  const backwards = checkWords(
    "a b",
    [
      { end: 1, start: 0.5, text: "a" },
      { end: 0.3, start: 0.1, text: "b" },
    ],
    1
  );
  assert.equal(backwards.ok, false);
});

test("a preset's tag goes where its placement says, once", () => {
  const text = "One, two. Three!";
  assert.equal(withTag(text, undefined), text);
  assert.equal(
    withTag(text, { placement: "sentence", tag: "[calm]" }),
    "[calm] One, two. [calm] Three!"
  );
  assert.equal(
    withTag(text, { placement: "clause", tag: "[calm]" }),
    "[calm] One, [calm] two. [calm] Three!"
  );
  assert.equal(
    withTag("[calm] One. Two.", { placement: "sentence", tag: "[calm]" }),
    "[calm] One. [calm] Two."
  );
});

test("word times past the end of the audio are dropped, never trimmed", () => {
  const late = checkWords(
    "a b",
    [
      { end: 0.4, start: 0, text: "a" },
      { end: 1.4, start: 0.5, text: "b" },
    ],
    1
  );
  assert.equal(late.ok, false);
});

test("word times are kept only when each is the text's word, not merely as many", () => {
  const given = [
    { end: 0.2, start: 0, text: "e" },
    { end: 0.4, start: 0.25, text: "mail" },
    { end: 0.6, start: 0.45, text: "now" },
  ];
  const checked = checkWords("e-mail now please", given, 1);
  assert.equal(checked.ok, false);
  // Case, punctuation and compatibility forms do not count as different words.
  assert.equal(
    checkWords(
      "Ｅmail, now!",
      [
        { end: 0.2, start: 0, text: "email" },
        { end: 0.6, start: 0.45, text: "Now" },
      ],
      1
    ).ok,
    true
  );
});

test("word times starting before the audio are dropped, saying so", () => {
  const early = checkWords(
    "a b",
    [
      { end: 0.2, start: -0.03, text: "a" },
      { end: 0.5, start: 0.3, text: "b" },
    ],
    1
  );
  assert.deepEqual(early, {
    ok: false,
    why: "the provider's word times start before the audio",
  });
});

test("a token with no letter or digit is no word: a spaced dash leaves the word times intact", () => {
  const given = [
    { end: 0.3, start: 0, text: "Wait" },
    { end: 0.8, start: 0.5, text: "what?" },
  ];
  assert.equal(checkWords("Wait — what?", given, 1).ok, true);
  assert.equal(
    checkWords(
      "Hello world",
      [
        { end: 0.3, start: 0, text: "Hello" },
        { end: 0.35, start: 0.3, text: "," },
        { end: 0.8, start: 0.4, text: "world" },
      ],
      1
    ).ok,
    true
  );
});

test("an audio tag goes without a trace, as the router drops it, so a glued tag joins its words", () => {
  assert.deepEqual(wordsOf("Really?[laughs]Yes, fine."), [
    "Really?Yes,",
    "fine.",
  ]);
});

test("a tag is read as the router reads one: from the last [ before a ], on one line", () => {
  assert.deepEqual(wordsOf("a [b c [d] e"), ["a", "[b", "c", "e"]);
  assert.deepEqual(wordsOf("a [b\nc] d"), ["a", "[b", "c]", "d"]);
});
