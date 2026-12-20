import { Effect } from "effect";

import { ClipFailed, contains } from "./clip-contract.ts";
import type {
  ClipRequest,
  Span,
  TimedText,
  TimedTrack,
} from "./clip-contract.ts";

type Correction = NonNullable<typeof TimedTrack.Type.corrections>[number];

const intersects = (a: Span, b: Span) =>
  a.start_ms < b.end_ms && b.start_ms < a.end_ms;

const ordered = (earlier: Span, later: Span) =>
  earlier.end_ms <= later.start_ms;

// Integer interpolation rounds shared boundaries the same way on both sides.
const mapped = ({ track, recording }: Correction, ms: number) => {
  const length = BigInt(track.end_ms - track.start_ms);
  const distance =
    BigInt(ms - track.start_ms) * BigInt(recording.end_ms - recording.start_ms);
  return recording.start_ms + Number((distance + length / 2n) / length);
};

const unavailable = { status: "voice_required" } as const;
const invalid = () => new ClipFailed({ reason: "invalid_timing" });

const validCorrections = (corrections: typeof TimedTrack.Type.corrections) => {
  let previous: Correction | undefined;
  for (const piece of corrections ?? []) {
    if (
      previous &&
      (!ordered(previous.track, piece.track) ||
        !ordered(previous.recording, piece.recording))
    ) {
      return false;
    }
    previous = piece;
  }

  return true;
};

export const align = ({ source, track, context }: typeof ClipRequest.Type) =>
  Effect.gen(function* alignCues() {
    if (!track) {
      return unavailable;
    }
    if (
      track.source.sha256 !== source.sha256 ||
      track.source.source_id !== source.source_id ||
      track.source.origin_ms !== source.origin_ms
    ) {
      return yield* new ClipFailed({ reason: "wrong_recording" });
    }

    const { corrections } = track;
    if (!validCorrections(corrections)) {
      return yield* invalid();
    }

    const cues: { text: string; original: Span; recording: Span }[] = [];
    let index = 0;
    let last: Span | undefined;
    for (const { text, range } of track.cues) {
      if (last && !ordered(last, range)) {
        return yield* invalid();
      }
      last = range;
      let recording = range;
      if (corrections) {
        let piece = corrections[index];
        while (piece && piece.track.end_ms <= range.start_ms) {
          index += 1;
          piece = corrections[index];
        }
        // A gap is a cut. Never guess which words survived a cut within a cue.
        if (!piece || !intersects(piece.track, range)) {
          continue;
        }
        if (!contains(piece.track, range)) {
          return yield* invalid();
        }
        recording = {
          start_ms: mapped(piece, range.start_ms),
          end_ms: mapped(piece, range.end_ms),
        };
        if (recording.start_ms >= recording.end_ms) {
          return yield* invalid();
        }
      }
      if (intersects(context, recording)) {
        cues.push({ original: range, recording, text });
      }
    }
    const [first, ...rest] = cues;
    if (!first) {
      return unavailable;
    }
    return {
      corrected: corrections !== undefined,
      cues: [first, ...rest],
      kind: track.kind,
      precision: track.precision,
      status: "available",
    } satisfies typeof TimedText.Type;
  });

export const windowText = (track: typeof TimedText.Type, window: Span) => {
  if (track.status === "voice_required") {
    return unavailable;
  }
  const cues = track.cues.flatMap(({ recording, text }, index) =>
    intersects(window, recording)
      ? [
          {
            index,
            text,
            partial: !contains(window, recording),
            start_ms: Math.max(0, recording.start_ms - window.start_ms),
            end_ms: Math.min(window.end_ms, recording.end_ms) - window.start_ms,
          },
        ]
      : []
  );
  return cues.length === 0 ? unavailable : { ...track, cues };
};
