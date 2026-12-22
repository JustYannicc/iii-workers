// What the capture index keeps per capture: the item's metadata and where its contents are in
// storage. Small and free of the person's words: text and audio are only refs by hash.
import { Schema } from "effect";

import { TranscriptionStatusSchema } from "./contracts.ts";
import { maxInline } from "./validation.ts";

const TranscriptionSchema = Schema.Struct({
  status: TranscriptionStatusSchema,
  failures: Schema.Int,
  nextAt: Schema.Int,
  lease: Schema.optionalKey(Schema.String),
});
export type Transcription = typeof TranscriptionSchema.Type;

export const requested = (bytes: number): Transcription => ({
  status: bytes > maxInline ? "too_large" : "queued",
  failures: 0,
  nextAt: 0,
});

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
  sample: Schema.optionalKey(StoredObject),
  text: Schema.NullOr(StoredObject),
  title: Schema.optionalKey(StoredObject),
  titleEnabledAtSave: Schema.optionalKey(Schema.Boolean),
  titleAttempts: Schema.optionalKey(Schema.Int),
  titleFailures: Schema.optionalKey(Schema.Int),
  titleLeaseUntil: Schema.optionalKey(Schema.Int),
  titleRetryAt: Schema.optionalKey(Schema.Int),
  titleRetryKey: Schema.optionalKey(Schema.String),
  titleSettingsResetAt: Schema.optionalKey(Schema.Int),
  transcript: Schema.optionalKey(StoredObject),
  transcription: Schema.optionalKey(TranscriptionSchema),
  version: Schema.Literal(1),
  wav: Schema.NullOr(StoredObject),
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
  sameObject(a.wav, b.wav);

/** The object keys a record points at. */
export const keysOf = (record: CaptureRecord): readonly string[] =>
  [
    record.text?.key,
    record.wav?.key,
    record.sample?.key,
    record.title?.key,
    record.transcript?.key,
  ].filter((key): key is string => key !== undefined);
