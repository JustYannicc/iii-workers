import assert from "node:assert/strict";
import { test } from "node:test";

import {
  chooseTrack,
  clock,
  fromJson3,
  fromVtt,
  fromWhisper,
} from "../src/captions.ts";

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
  // A language asked for wins among the written tracks, by its base when not exactly there.
  assert.deepEqual(
    chooseTrack(
      { automatic: [], spoken: "de", written: ["de", "fr-FR", "en"] },
      "fr"
    ),
    { code: "fr-FR", origin: "written" }
  );
  assert.equal(clock(75), "1:15");
  assert.equal(clock(3661), "1:01:01");
});
