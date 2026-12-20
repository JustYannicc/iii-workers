import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { Effect } from "effect";
import { test } from "vitest";

import { fromVtt } from "../src/captions.ts";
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
