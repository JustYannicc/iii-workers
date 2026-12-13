import assert from "node:assert/strict";

import { test } from "vitest";

import { trackCode, withoutToolWords } from "../src/warnings.ts";

const OLD =
  'It lists captions, and they could not be fetched (The captions could not be fetched: ERROR: Unable to download (en). HTTP Error 429). The transcript was made from the audio by the Whisper "base" speech model: names and rare words may be wrong.';

test("a kept warning loses the tool's words in brackets, and keeps the rest", () => {
  assert.equal(
    withoutToolWords(OLD),
    'It lists captions, and they could not be fetched. The transcript was made from the audio by the Whisper "base" speech model: names and rare words may be wrong.'
  );
  // Today's words, and any other warning, are left as they are.
  const today =
    'It lists captions, and they could not be fetched. The transcript was made from the audio by the Whisper "base" speech model: names and rare words may be wrong.';
  assert.equal(withoutToolWords(today), today);
  assert.equal(withoutToolWords("It has no captions."), "It has no captions.");
});

test("a warning that repeats the words many times is read in one pass", () => {
  const long = `${"It lists captions, and they could not be fetched (".repeat(20_000)}x`;
  assert.equal(withoutToolWords(long), long);
});

test("only a language code names a caption track", () => {
  for (const code of ["en", "pt-BR", "zh-Hans", "en-orig", "sr_Latn"]) {
    assert.equal(trackCode(code), code);
  }
  for (const code of [
    "",
    "en (see https://example.org)",
    "a".repeat(40),
    "e",
  ]) {
    assert.equal(trackCode(code), null);
  }
});
