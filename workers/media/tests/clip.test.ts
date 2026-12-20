import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { Effect } from "effect";
import { test } from "vitest";

import {
  attachTimedText,
  editClip,
  cutClip,
  playClip,
  restoreClip,
} from "../src/clip.ts";

// Every sample identifies its frame. A wrong start can still have the right duration.
const recording = (rate = 8000) => {
  const bytes = Buffer.alloc(44 + rate * 2);
  bytes.write("RIFF");
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write("WAVEfmt ", 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(rate, 24);
  bytes.writeUInt32LE(rate * 2, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write("data", 36);
  bytes.writeUInt32LE(bytes.length - 44, 40);
  for (let frame = 0; frame < rate; frame += 1) {
    bytes.writeUInt16LE(frame, 44 + frame * 2);
  }
  return bytes;
};

const digest = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");
const range = (start_ms: number, end_ms: number) => ({ start_ms, end_ms });
const source = {
  source_id: "episode-a",
  origin_ms: 12_000,
  sha256: digest(recording()),
};
const request = {
  source,
  context: range(12_100, 12_900),
  selection: range(12_250, 12_750),
};

test("a kept buffer clip survives losing the source, with its exact range and wider context", () => {
  const bytes = recording();
  const clip = Effect.runSync(cutClip(bytes, request));
  assert.deepEqual(clip, Effect.runSync(cutClip(recording(), request)));
  bytes.fill(0);
  const restored = Effect.runSync(
    restoreClip(clip.id, JSON.stringify(clip.manifest), Buffer.from(clip.audio))
  );
  assert.deepEqual(restored.manifest.source, source);
  assert.deepEqual(restored.manifest.selection, request.selection);
  assert.deepEqual(restored.manifest.context, request.context);
  assert.equal(restored.manifest.audio_sha256, digest(restored.audio));
  assert.equal(restored.manifest.timed_text.status, "voice_required");
  assert.deepEqual(
    restored.audio.subarray(44),
    recording().subarray(44 + 800 * 2, 44 + 7200 * 2)
  );
  const played = Effect.runSync(playClip(restored));
  assert.deepEqual(
    played.audio.subarray(44),
    recording().subarray(44 + 2000 * 2, 44 + 6000 * 2)
  );
  assert.equal(played.audio.readUInt32LE(40), 8000);
  assert.equal(played.audio.readUInt32LE(4), 8036);
  const widened = Effect.runSync(playClip(restored, request.context));
  assert.deepEqual(widened.audio, restored.audio);
});

test("the same story with different bytes cannot replace the recording or its timing", () => {
  const changed = recording();
  changed.writeUInt16LE(123, 44);
  assert.equal(
    Effect.runSync(Effect.flip(cutClip(changed, request))).reason,
    "wrong_recording"
  );
  const clip = Effect.runSync(cutClip(recording(), request));
  for (const other of [
    { ...source, sha256: digest(changed) },
    { ...source, origin_ms: 0 },
    { ...source, source_id: "episode-b" },
  ]) {
    const failed = Effect.runSync(
      Effect.flip(
        attachTimedText(clip, {
          source: other,
          kind: "captions",
          precision: "segment",
          cues: [{ range: request.selection, text: "other" }],
        })
      )
    );
    assert.equal(failed.reason, "wrong_recording");
  }
});

test("a missing file is incomplete, and changing either file breaks restore", () => {
  const clip = Effect.runSync(cutClip(recording(), request));
  const json = JSON.stringify(clip.manifest);
  assert.equal(
    Effect.runSync(Effect.flip(restoreClip(clip.id, json))).reason,
    "missing_audio"
  );
  assert.equal(
    Effect.runSync(
      Effect.flip(
        restoreClip(clip.id, json.replace("episode-a", "episode-b"), clip.audio)
      )
    ).reason,
    "damaged_clip"
  );
  clip.audio.fill(0, 44);
  assert.equal(
    Effect.runSync(Effect.flip(playClip(clip))).reason,
    "damaged_clip"
  );
  assert.equal(
    Effect.runSync(Effect.flip(restoreClip(clip.id, "{", clip.audio))).reason,
    "invalid_input"
  );
});

test("range checks refuse impossible, shifted and incomplete clips", () => {
  for (const selection of [
    range(12_345, 12_345),
    range(12_750, 12_250),
    range(-1, 1),
    range(12_250.5, 12_750),
  ]) {
    assert.equal(
      Effect.runSync(
        Effect.flip(cutClip(recording(), { ...request, selection }))
      ).reason,
      "invalid_input"
    );
  }
  for (const context of [range(11_999, 12_900), range(12_100, 13_001)]) {
    assert.equal(
      Effect.runSync(Effect.flip(cutClip(recording(), { ...request, context })))
        .reason,
      "outside_recording"
    );
  }
  const clip = Effect.runSync(cutClip(recording(), request));
  assert.equal(
    Effect.runSync(Effect.flip(playClip(clip, range(12_099, 12_600)))).reason,
    "outside_context"
  );
});

test("a 44.1 kHz edit uses the original frame clock and adjacent cuts meet", () => {
  const bytes = recording(44_100);
  const clip = Effect.runSync(
    cutClip(bytes, {
      source: { ...source, origin_ms: 0, sha256: digest(bytes) },
      context: range(1, 19),
      selection: range(3, 12),
    })
  );
  const left = Effect.runSync(playClip(clip, range(1, 5)));
  const right = Effect.runSync(playClip(clip, range(5, 19)));
  assert.equal(right.audio.readUInt16LE(44), 221);
  assert.deepEqual(
    Buffer.concat([left.audio.subarray(44), right.audio.subarray(44)]),
    clip.audio.subarray(44)
  );
});

test("stereo clips keep both channels and strip an extended format and padded metadata", () => {
  const bytes = Buffer.alloc(62 + 8000 * 4);
  recording().copy(bytes, 0, 0, 36);
  bytes.writeUInt32LE(bytes.length - 8, 4);
  // The fmt chunk has a zero-length extension.
  bytes.writeUInt32LE(18, 16);
  bytes.writeUInt16LE(2, 22);
  bytes.writeUInt32LE(32_000, 28);
  bytes.writeUInt16LE(4, 32);
  bytes.write("LIST", 38);
  bytes.writeUInt32LE(7, 42);
  bytes.write("private", 46);
  bytes.write("data", 54);
  bytes.writeUInt32LE(32_000, 58);
  for (let frame = 0; frame < 8000; frame += 1) {
    bytes.writeInt16LE(frame, 62 + frame * 4);
    bytes.writeInt16LE(-frame, 64 + frame * 4);
  }
  const clip = Effect.runSync(
    cutClip(bytes, {
      ...request,
      source: { ...source, sha256: digest(bytes) },
    })
  );
  assert.equal(clip.audio.includes("private"), false);
  const { audio } = Effect.runSync(playClip(clip));
  assert.equal(audio.readUInt16LE(22), 2);
  assert.equal(audio.readUInt32LE(40), 16_000);
  assert.deepEqual(
    audio.subarray(44),
    bytes.subarray(62 + 2000 * 4, 62 + 6000 * 4)
  );
});

test("reject malformed WAV even when the supplied digest matches", () => {
  for (const at of [0, 4, 16, 20, 22, 24, 28, 32, 34, 36, 40]) {
    const bytes = recording();
    bytes.writeUInt16LE(3, at);
    const bad = cutClip(bytes, {
      ...request,
      source: { ...source, sha256: digest(bytes) },
    });
    assert.equal(Effect.runSync(Effect.flip(bad)).reason, "invalid_audio");
  }
});

const cue = (start: number, end: number, text: string) => ({
  range: range(start, end),
  text,
});
const track = {
  source,
  kind: "captions",
  precision: "word",
  corrections: [
    { track: range(0, 200), recording: range(12_100, 12_500) },
    { track: range(400, 800), recording: range(12_500, 12_900) },
  ],
  cues: [
    cue(0, 75, "before"),
    cue(75, 150, "one"),
    cue(150, 200, "two"),
    cue(200, 400, "removed"),
    cue(400, 700, "three"),
    cue(700, 800, "after"),
  ],
} as const;

test("drift and a removed interval map words to the original recording and the playback clock", () => {
  const clip = Effect.runSync(cutClip(recording(), { ...request, track }));
  const later = Effect.runSync(
    attachTimedText(Effect.runSync(cutClip(recording(), request)), track)
  );
  assert.deepEqual(later, clip);
  const played = Effect.runSync(playClip(clip));
  assert.deepEqual(played.timed_text, {
    status: "available",
    kind: "captions",
    precision: "word",
    corrected: true,
    cues: [
      { index: 1, text: "one", start_ms: 0, end_ms: 150, partial: false },
      { index: 2, text: "two", start_ms: 150, end_ms: 250, partial: false },
      { index: 3, text: "three", start_ms: 250, end_ms: 500, partial: true },
    ],
  });
  const edited = Effect.runSync(editClip(clip, { first_cue: 2, last_cue: 3 }));
  assert.notEqual(edited.id, clip.id);
  assert.deepEqual(edited.manifest.selection, range(12_400, 12_800));
  assert.deepEqual(clip.manifest.selection, request.selection);
  assert.deepEqual(
    Effect.runSync(playClip(edited)).audio,
    Effect.runSync(playClip(clip, range(12_400, 12_800))).audio
  );
  assert.equal(
    Effect.runSync(Effect.flip(editClip(clip, { first_cue: 1, last_cue: 6 })))
      .reason,
    "invalid_timing"
  );
});

test("ambiguous cuts and reversed or overlapping time maps fail without guessing words", () => {
  for (const changed of [
    { ...track, cues: [cue(175, 410, "crosses the cut")] },
    { ...track, cues: [cue(55, 105, "a"), cue(80, 110, "b")] },
    {
      ...track,
      corrections: [track.corrections[1], track.corrections[0]] as const,
    },
    {
      ...track,
      corrections: [
        track.corrections[0],
        { track: range(400, 800), recording: range(12_400, 12_800) },
      ] as const,
    },
  ]) {
    assert.equal(
      Effect.runSync(
        Effect.flip(cutClip(recording(), { ...request, track: changed }))
      ).reason,
      "invalid_timing"
    );
  }
});
