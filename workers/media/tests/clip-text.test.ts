import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { Effect } from "effect";
import { test } from "vitest";

import { fromJson3, fromVtt } from "../src/captions.ts";
import { segmentTrack, timedTextFor } from "../src/clip.ts";

const bytes = Buffer.from("opaque recording bytes");
const source = {
  origin_ms: 5000,
  sha256: createHash("sha256").update(bytes).digest("hex"),
  source_id: "episode-b",
};
const range = { start_ms: 5250, end_ms: 5750 };

test("existing WebVTT segments keep their precision and exclude both adjacent cues", () => {
  const lines = fromVtt(`WEBVTT

00:00:00.000 --> 00:00:00.250
earlier

00:00:00.250 --> 00:00:00.750
a few words

00:00:00.750 --> 00:00:01.000
later`);
  const track = segmentTrack(source, "captions", lines);
  const words = Effect.runSync(timedTextFor(bytes, source, range, track));
  assert.deepEqual(words, {
    status: "available",
    precision: "segment",
    corrected: false,
    kind: "captions",
    cues: [
      {
        index: 0,
        start_ms: 0,
        end_ms: 500,
        text: "a few words",
        partial: false,
      },
    ],
  });
  const changed = Buffer.from("other recording bytes");
  assert.equal(
    Effect.runSync(Effect.flip(timedTextFor(changed, source, range, track)))
      .reason,
    "wrong_recording"
  );
});

test("missing or out-of-range text stays absent, even when other cues are timed", () => {
  const later = segmentTrack(source, "automatic_captions", [
    { start: 1, end: 2, text: "later" },
  ]);
  for (const track of [undefined, later]) {
    assert.deepEqual(
      Effect.runSync(timedTextFor(bytes, source, range, track)),
      { status: "voice_required" }
    );
  }
});

test("an untimed last JSON3 caption or a shared WebVTT start leaves the usable cues", () => {
  const json = fromJson3(
    JSON.stringify({
      events: [
        { tStartMs: 250, dDurationMs: 500, segs: [{ utf8: "kept" }] },
        { tStartMs: 750, segs: [{ utf8: "no end" }] },
      ],
    })
  );
  const vtt = fromVtt(`WEBVTT

00:00:00.250 --> 00:00:00.500
superseded

00:00:00.250 --> 00:00:00.750
kept`);
  for (const lines of [json, vtt]) {
    const track = segmentTrack(source, "captions", lines);
    const words = Effect.runSync(timedTextFor(bytes, source, range, track));
    assert.equal(words.status, "available");
    assert.deepEqual(
      words.cues.map(({ text }) => text),
      ["kept"]
    );
  }
});

test("the beginning of a buffer and the precision of a correction bound the track", () => {
  const earlier = { start_ms: 4999, end_ms: 5500 };
  assert.equal(
    Effect.runSync(Effect.flip(timedTextFor(bytes, source, earlier))).reason,
    "outside_recording"
  );
  const compressed = {
    source,
    kind: "captions",
    precision: "word",
    corrections: [{ track: { start_ms: 0, end_ms: 10_000 }, recording: range }],
    cues: [{ range: { start_ms: 0, end_ms: 4 }, text: "short" }],
  } as const;
  assert.equal(
    Effect.runSync(Effect.flip(timedTextFor(bytes, source, range, compressed)))
      .reason,
    "invalid_timing"
  );
});
