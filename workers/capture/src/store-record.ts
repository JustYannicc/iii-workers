// What the capture index keeps per capture: the item's metadata and where its contents are in
// storage. Small and free of the person's words: text and audio are only refs by hash.
import { Schema } from "effect";

import { PictureSchema, TranscriptionStatusSchema } from "./contracts.ts";

const TranscriptionSchema = Schema.Struct({
  status: TranscriptionStatusSchema,
  failures: Schema.Int,
  nextAt: Schema.Int,
  lease: Schema.optionalKey(Schema.String),
});
export type Transcription = typeof TranscriptionSchema.Type;

export const requested: Transcription = {
  status: "queued",
  failures: 0,
  nextAt: 0,
};

/** Where one piece of a capture is, and what it must read back as. */
export const StoredObject = Schema.Struct({
  bytes: Schema.Int,
  key: Schema.String,
  sha256: Schema.String,
});
export type ObjectRef = typeof StoredObject.Type;

export const StoredCapture = Schema.Struct({
  audio: Schema.Literals(["", "wav"]),
  createdAt: Schema.Int,
  id: Schema.String,
  source: Schema.Literals(["android", "ride", "mac", "windows", "clip"]),
  /** A clean-up of the transcript that is still to be done. */
  cleanup: Schema.optionalKey(
    Schema.Struct({
      failures: Schema.Int,
      /** The model whose usage limit is reached, while waiting for it. */
      limited: Schema.optionalKey(Schema.String),
      nextAt: Schema.Int,
    })
  ),
  /** The transcript as it was heard, once `transcript` is the cleaned one. */
  heard: Schema.optionalKey(StoredObject),
  /** Moments marked while recording, in seconds from the start. */
  marks: Schema.optionalKey(Schema.Array(Schema.Int)),
  /** Pictures the capture was sent with, in their order. */
  pictures: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({ ...StoredObject.fields, type: PictureSchema.fields.type })
    )
  ),
  /** Text marked in another app. Part of the original, and never the person's own words. */
  quote: Schema.optionalKey(StoredObject),
  sample: Schema.optionalKey(StoredObject),
  /** The recording's length. Captures kept before it was written down have none. */
  seconds: Schema.optionalKey(Schema.Finite),
  text: Schema.NullOr(StoredObject),
  title: Schema.optionalKey(StoredObject),
  titleEnabledAtSave: Schema.optionalKey(Schema.Boolean),
  titleAttempts: Schema.optionalKey(Schema.Int),
  titleFailures: Schema.optionalKey(Schema.Int),
  titleLeaseUntil: Schema.optionalKey(Schema.Int),
  titleRetryAt: Schema.optionalKey(Schema.Int),
  // Keep both old model settings fields so a compare-and-set still matches older records.
  titleRetryKey: Schema.optionalKey(Schema.String),
  titleSettingsResetAt: Schema.optionalKey(Schema.Int),
  transcript: Schema.optionalKey(StoredObject),
  transcription: Schema.optionalKey(TranscriptionSchema),
  version: Schema.Literal(1),
  wav: Schema.NullOr(StoredObject),
  /** The times of the transcript's words. */
  words: Schema.optionalKey(StoredObject),
});
export type CaptureRecord = typeof StoredCapture.Type;

const sameObject = (a: ObjectRef | null, b: ObjectRef | null) =>
  a === null || b === null
    ? a === b
    : a.bytes === b.bytes && a.key === b.key && a.sha256 === b.sha256;

/** Whether two records describe exactly the same capture: an exact retry. */
export const sameRecord = (a: CaptureRecord, b: CaptureRecord): boolean =>
  a.version === b.version &&
  a.id === b.id &&
  a.createdAt === b.createdAt &&
  a.source === b.source &&
  a.audio === b.audio &&
  sameObject(a.text, b.text) &&
  sameObject(a.quote ?? null, b.quote ?? null) &&
  sameObject(a.wav, b.wav) &&
  (a.pictures?.length ?? 0) === (b.pictures?.length ?? 0) &&
  (a.pictures ?? []).every((picture, at) => {
    const other = b.pictures?.[at];
    return (
      other !== undefined &&
      picture.type === other.type &&
      sameObject(picture, other)
    );
  });

/** Until when a clean-up waits for the model's usage limit. A try under way is no such wait. */
export const limitedUntil = ({ cleanup }: CaptureRecord) =>
  cleanup?.limited === undefined ? undefined : cleanup.nextAt;

/** The object keys a record points at. */
export const keysOf = (record: CaptureRecord): readonly string[] =>
  [
    record.text?.key,
    record.quote?.key,
    record.wav?.key,
    record.sample?.key,
    record.title?.key,
    record.transcript?.key,
    record.heard?.key,
    record.words?.key,
    ...(record.pictures ?? []).map(({ key }) => key),
  ].filter((key): key is string => key !== undefined);
