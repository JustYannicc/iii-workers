import { Data, Effect, Schema } from "effect";

export class ClipFailed extends Data.TaggedError("ClipFailed")<{
  readonly reason:
    | "invalid_input"
    | "wrong_recording"
    | "invalid_audio"
    | "outside_recording"
    | "outside_context"
    | "invalid_timing"
    | "missing_audio"
    | "damaged_clip";
}> {}

export const digest = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u));
const ms = Schema.Natural;
const nonblank = Schema.String.check(Schema.isPattern(/\S/u));

export const Recording = Schema.Struct({
  source_id: nonblank,
  sha256: digest,
  origin_ms: ms,
});

export const TimeRange = Schema.Struct({
  start_ms: ms,
  end_ms: ms,
}).check(Schema.makeFilter((span) => span.start_ms < span.end_ms));
export type Span = typeof TimeRange.Type;

export const contains = (outer: Span, inner: Span) =>
  outer.start_ms <= inner.start_ms && inner.end_ms <= outer.end_ms;

export const CueRange = Schema.Struct({
  first_cue: Schema.Natural,
  last_cue: Schema.Natural,
}).check(Schema.makeFilter((span) => span.first_cue <= span.last_cue));

const cue = Schema.Struct({
  range: TimeRange,
  text: nonblank,
});

const precision = Schema.Literals(["word", "segment"]);
const kind = Schema.Literals(["captions", "automatic_captions", "speech"]);

export const TimedTrack = Schema.Struct({
  source: Recording,
  kind,
  precision,
  cues: Schema.Array(cue),
  // Each pair maps a continuous stretch of the text clock onto the recording.
  corrections: Schema.optionalKey(
    Schema.NonEmptyArray(
      Schema.Struct({ track: TimeRange, recording: TimeRange })
    )
  ),
});

export const ClipRequest = Schema.Struct({
  source: Recording,
  context: TimeRange,
  selection: TimeRange,
  track: Schema.optionalKey(TimedTrack),
});

export const TimedText = Schema.Union([
  Schema.Struct({ status: Schema.Literal("voice_required") }),
  Schema.Struct({
    status: Schema.Literal("available"),
    kind,
    precision,
    corrected: Schema.Boolean,
    cues: Schema.NonEmptyArray(
      Schema.Struct({
        text: nonblank,
        original: TimeRange,
        recording: TimeRange,
      })
    ),
  }),
]);

export const ClipManifest = Schema.Struct({
  version: Schema.Literal(1),
  source: Recording,
  context: TimeRange,
  selection: TimeRange,
  audio_sha256: digest,
  timed_text: TimedText,
});

export const checked = <S extends Schema.Top>(schema: S, value: S["Encoded"]) =>
  Schema.decodeEffect(schema)(value, { onExcessProperty: "error" }).pipe(
    Effect.mapError(() => new ClipFailed({ reason: "invalid_input" }))
  );
