import * as Schema from "effect/Schema";
import { defineFunction } from "iii-effect/contract";

export const ItemSchema = Schema.Struct({
  audio: Schema.Literals(["", "wav"]),
  createdAt: Schema.Int,
  id: Schema.String,
  source: Schema.Literals(["android", "ride", "mac", "windows", "clip"]),
  text: Schema.String,
});
export type Item = typeof ItemSchema.Type;

export const PreviewSchema = Schema.Struct({
  ...ItemSchema.fields,
  title: Schema.String,
  truncated: Schema.Boolean,
});
export type Preview = typeof PreviewSchema.Type;

export const DetailSchema = Schema.Struct({
  ...ItemSchema.fields,
  title: Schema.optionalKey(Schema.String),
  transcript: Schema.optionalKey(Schema.String),
});
export type Detail = typeof DetailSchema.Type;

export class CaptureError extends Schema.TaggedError<CaptureError>()(
  "CaptureError",
  {
    reason: Schema.Literals([
      "invalid",
      "missing",
      "conflict",
      "unavailable",
      "voice_unavailable",
      "too_large",
    ]),
  }
) {}

const Reference = Schema.Struct({ id: Schema.String });
const receipt = Schema.Struct({ created: Schema.Boolean, id: Schema.String });

export const put = defineFunction({
  callers: "app",
  description:
    "Keep an original text capture or a short WAV with optional text. Reuse the same id only for an identical retry.",
  error: CaptureError,
  id: "capture::put",
  input: Schema.Struct({
    item: ItemSchema,
    wavBase64: Schema.optionalKey(Schema.String),
  }),
  onBehalf: "nobody_else",
  output: receipt,
});

export const get = defineFunction({
  callers: "app",
  description:
    "Read a capture by id with up to 4 MiB of text and transcript. Use the device endpoint for larger captures.",
  error: CaptureError,
  id: "capture::get",
  input: Reference,
  output: DetailSchema,
  readOnly: true,
});

export const list = defineFunction({
  callers: "app",
  description:
    "Read up to 100 recent previews, newest first. Open a capture by id for the full text.",
  error: CaptureError,
  id: "capture::recent",
  input: Schema.Struct({}),
  output: Schema.Array(PreviewSchema),
  readOnly: true,
});

export const transcribe = defineFunction({
  callers: "app",
  description:
    "Transcribe one short saved WAV using the configured voice worker. The original stays unchanged.",
  error: CaptureError,
  id: "capture::transcribe",
  input: Reference,
  onBehalf: "nobody_else",
  output: Schema.Struct({ text: Schema.String }),
});

export const saved = defineFunction({
  description: "Announce a new durable capture by its id without its contents.",
  id: "capture::on-saved",
  input: Reference,
  output: Reference,
  private: true,
});

export const status = defineFunction({
  description:
    "Read capture protocol capabilities without reading any captures.",
  id: "capture::status",
  input: Schema.Struct({}),
  output: Schema.Struct({ protocol: Schema.Int, voice: Schema.String }),
  readOnly: true,
});
