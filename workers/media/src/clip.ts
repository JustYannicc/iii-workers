import { createHash } from "node:crypto";

import { Effect, Schema } from "effect";

import {
  checked,
  ClipFailed,
  ClipManifest,
  ClipRequest,
  contains,
  CueRange,
  TimeRange,
} from "./clip-contract.ts";
import type { Recording, Span, TimedTrack } from "./clip-contract.ts";
import { align, windowText } from "./clip-text.ts";
import { sliceWave } from "./clip-wave.ts";
import type { Segment } from "./contracts.ts";

export {
  ClipFailed,
  ClipManifest,
  ClipRequest,
  Recording,
  TimedTrack,
  TimeRange,
} from "./clip-contract.ts";

export interface Clip {
  readonly id: string;
  readonly manifest: typeof ClipManifest.Type;
  readonly audio: Buffer;
}

const sha256 = (bytes: Uint8Array | string) =>
  createHash("sha256").update(bytes).digest("hex");
// Schema encoding gives every construction path the same field order.
const manifestJson = Schema.fromJsonString(ClipManifest);
const encodeManifest = Schema.encodeSync(manifestJson);
const identity = (manifest: Clip["manifest"]) =>
  sha256(encodeManifest(manifest));

/** Adapt already matched media segments. Seconds count from the first sample of the input. */
export const segmentTrack = (
  source: typeof Recording.Type,
  kind: typeof TimedTrack.Type.kind,
  segments: readonly Segment[]
): typeof TimedTrack.Type => ({
  source,
  kind,
  precision: "segment",
  cues: segments.flatMap(({ start, end, text }) => {
    const from = Math.round(start * 1000);
    const to = Math.round(end * 1000);
    // A superseded caption or a missing end can leave no playable interval.
    if (
      start >= 0 &&
      end >= start &&
      Number.isSafeInteger(from) &&
      from === to
    ) {
      return [];
    }
    return [
      {
        text,
        range: {
          start_ms: source.origin_ms + from,
          end_ms: source.origin_ms + to,
        },
      },
    ];
  }),
});

/** Check timed text against the exact bytes even when the container cannot be cut here. */
export const timedTextFor = (
  bytes: Uint8Array,
  source: typeof Recording.Type,
  range: Span,
  track?: typeof TimedTrack.Type
) =>
  Effect.gen(function* matchText() {
    const window = { source, context: range, selection: range };
    const request = yield* checked(
      ClipRequest,
      track === undefined ? window : { ...window, track }
    );
    if (sha256(bytes) !== request.source.sha256) {
      return yield* new ClipFailed({ reason: "wrong_recording" });
    }
    if (request.context.start_ms < request.source.origin_ms) {
      return yield* new ClipFailed({ reason: "outside_recording" });
    }
    return windowText(yield* align(request), request.context);
  });

/** The supplied digest names the original bytes, including any container metadata. */
export const cutClip = (input: Uint8Array, request: typeof ClipRequest.Type) =>
  Effect.gen(function* cut() {
    const decoded = yield* checked(ClipRequest, request);
    const { source, context, selection } = decoded;
    if (!contains(context, selection)) {
      return yield* new ClipFailed({ reason: "outside_context" });
    }
    const bytes = Buffer.from(input);
    if (sha256(bytes) !== source.sha256) {
      return yield* new ClipFailed({ reason: "wrong_recording" });
    }
    const audio = yield* sliceWave(bytes, source.origin_ms, context);
    const timed_text = yield* align(decoded);
    const manifest = yield* checked(ClipManifest, {
      version: 1,
      audio_sha256: sha256(audio),
      source,
      context,
      selection,
      timed_text,
    });
    return { audio, manifest, id: identity(manifest) } satisfies Clip;
  });

/** Keep the expected id separately from the two files being restored. */
export const restoreClip = (id: string, metadata: string, bytes?: Uint8Array) =>
  Effect.gen(function* restore() {
    const manifest = yield* checked(manifestJson, metadata);
    if (!bytes) {
      return yield* new ClipFailed({ reason: "missing_audio" });
    }
    const audio = Buffer.from(bytes);
    if (
      identity(manifest) !== id ||
      sha256(audio) !== manifest.audio_sha256 ||
      !contains(manifest.context, manifest.selection) ||
      manifest.context.start_ms < manifest.source.origin_ms
    ) {
      return yield* new ClipFailed({ reason: "damaged_clip" });
    }
    yield* sliceWave(
      audio,
      manifest.source.origin_ms,
      manifest.context,
      manifest.context
    );
    return { id, manifest, audio } satisfies Clip;
  });

const verified = (clip: Clip) =>
  restoreClip(clip.id, JSON.stringify(clip.manifest), clip.audio);

type Edit = Span | typeof CueRange.Type;
const selection = (manifest: Clip["manifest"], edit: Edit) =>
  Effect.gen(function* chooseRange() {
    if ("first_cue" in edit) {
      const { first_cue, last_cue } = yield* checked(CueRange, edit);
      const track = manifest.timed_text;
      const cues = track.status === "available" ? track.cues : [];
      const first = cues[first_cue];
      const last = cues[last_cue];
      if (!first || !last) {
        return yield* new ClipFailed({ reason: "invalid_timing" });
      }
      return {
        start_ms: Math.max(first.recording.start_ms, manifest.context.start_ms),
        end_ms: Math.min(last.recording.end_ms, manifest.context.end_ms),
      };
    }
    const range = yield* checked(TimeRange, edit);
    if (!contains(manifest.context, range)) {
      return yield* new ClipFailed({ reason: "outside_context" });
    }
    return range;
  });

/** An edit keeps the context and produces a new id. Cue indexes refer to the kept track. */
export const editClip = (clip: Clip, edit: Edit) =>
  Effect.gen(function* editSelection() {
    const kept = yield* verified(clip);
    const range = yield* selection(kept.manifest, edit);
    const manifest = { ...kept.manifest, selection: range };
    return { manifest, audio: kept.audio, id: identity(manifest) };
  });

/** A later track must still name the original bytes, even after the source is gone. */
export const attachTimedText = (clip: Clip, track: typeof TimedTrack.Type) =>
  Effect.gen(function* attach() {
    const kept = yield* verified(clip);
    const { source, context, selection: range } = kept.manifest;
    const request = yield* checked(ClipRequest, {
      source,
      context,
      selection: range,
      track,
    });
    const timed_text = yield* align(request);
    if (timed_text.status !== "available") {
      return yield* new ClipFailed({ reason: "invalid_timing" });
    }
    const manifest = { ...kept.manifest, timed_text };
    return { manifest, audio: kept.audio, id: identity(manifest) };
  });

/** Both an edit and the saved selection use the source clock. Playback starts at zero. */
export const playClip = (clip: Clip, edit?: Edit) =>
  Effect.gen(function* play() {
    const { manifest, audio } = yield* verified(clip);
    const range = yield* selection(manifest, edit ?? manifest.selection);
    return {
      audio: yield* sliceWave(
        audio,
        manifest.source.origin_ms,
        range,
        manifest.context
      ),
      range,
      timed_text: windowText(manifest.timed_text, range),
    };
  });
