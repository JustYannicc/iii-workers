import assert from "node:assert/strict";
import { test } from "node:test";

import {
  chooseTrack,
  clock,
  fromJson3,
  fromVtt,
  fromWhisper,
  transcript,
} from "../src/captions.ts";
import { slice } from "../src/reading.ts";

await test("YouTube's json3 becomes one segment per caption, ends cut at the next start", () => {
  const segments = fromJson3(
    JSON.stringify({
      events: [
        {
          dDurationMs: 5000,
          segs: [{ utf8: "All right," }, { utf8: " so here we are" }],
          tStartMs: 1000,
        },
        { tStartMs: 2000 },
        { dDurationMs: 2000, segs: [{ utf8: "\n" }], tStartMs: 3000 },
        {
          dDurationMs: 2000,
          segs: [{ utf8: "in front of the elephants" }],
          tStartMs: 4000,
        },
      ],
    })
  );
  assert.deepEqual(segments, [
    { end: 4, start: 1, text: "All right, so here we are" },
    { end: 6, start: 4, text: "in front of the elephants" },
  ]);
  assert.deepEqual(fromJson3("not json"), []);
});

await test("rolling WebVTT captions lose their repeats and their markup", () => {
  const vtt = [
    "WEBVTT",
    "",
    "00:00:01.000 --> 00:00:03.000",
    "hello <c>there</c>",
    "",
    "00:00:03.000 --> 00:00:05.000",
    "hello there",
    "",
    "00:00:05.000 --> 00:00:07.000",
    "Tom &amp; Jerry",
  ].join("\n");
  assert.deepEqual(
    fromVtt(vtt).map((segment) => segment.text),
    ["hello there", "Tom & Jerry"]
  );
});

await test("whisper.cpp's JSON gives the segments and the language it heard", () => {
  const made = fromWhisper(
    JSON.stringify({
      result: { language: "de" },
      transcription: [
        { offsets: { from: 510, to: 4510 }, text: " Guten Tag." },
      ],
    })
  );
  assert.equal(made.language, "de");
  assert.deepEqual(made.segments, [
    { end: 4.51, start: 0.51, text: "Guten Tag." },
  ]);
});

await test("a written track wins; the automatic track is taken only in the language spoken", () => {
  assert.deepEqual(
    chooseTrack({
      automatic: ["de-orig", "de", "en"],
      spoken: "de",
      written: ["en", "de"],
    }),
    { code: "de", origin: "written" }
  );
  assert.deepEqual(
    chooseTrack({
      automatic: ["en", "de-orig", "fr"],
      spoken: "de",
      written: [],
    }),
    { code: "de-orig", origin: "automatic" }
  );
  // Without the language spoken, a translated automatic track is not guessed at.
  assert.equal(
    chooseTrack({ automatic: ["en", "fr"], spoken: null, written: [] }),
    undefined
  );
  assert.equal(
    chooseTrack({ automatic: [], spoken: "en", written: [] }),
    undefined
  );
});

await test("a transcript breaks into paragraphs at pauses, with times when asked", () => {
  const said = transcript([
    { end: 2, start: 0, text: "One." },
    { end: 4, start: 2, text: "Two." },
    { end: 3700, start: 3661, text: "Three." },
  ]);
  assert.equal(said.text, "One. Two.\n\nThree.");
  assert.equal(said.timedText, "[0:00] One. Two.\n\n[1:01:01] Three.");
  assert.equal(clock(75), "1:15");
});

await test("a long text is cut at a line end and says where to read on", () => {
  const text = `${"a".repeat(90)}\n${"b".repeat(50)}`;
  const first = slice(text, 0, 100);
  assert.equal(first.text, `${"a".repeat(90)}\n`);
  assert.equal(first.nextOffset, 91);
  const rest = slice(text, first.nextOffset ?? 0, 100);
  assert.equal(rest.text, "b".repeat(50));
  assert.equal(rest.nextOffset, null);
  // No line end near the cut: cut where the limit is.
  assert.equal(slice("c".repeat(300), 0, 100).nextOffset, 100);
  assert.deepEqual(slice("short", 99, 100), { nextOffset: null, text: "" });
  // A line end exactly at the limit does not push the answer past it.
  assert.equal(
    slice(`${"d".repeat(99)}\n${"e".repeat(50)}`, 0, 99).text.length,
    99
  );
});
