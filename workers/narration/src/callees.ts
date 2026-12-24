// The other workers narration calls, as far as it uses them: iii's model router, which holds
// every key and speaks; iii's voice worker, which owns the presets; iii's storage worker, which
// keeps the files.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

const optional = <S extends Schema.Top>(schema: S) =>
  Schema.optionalKey(Schema.NullOr(schema));

// https://github.com/iii-hq/workers/tree/main/llm-router (speech.rs), with word times and billed
// characters, which a router that does not have them leaves out. The length is the provider's own
// figure, else read from the audio by the router (since 1.7.4), else left out.
export const SpeakRequestSchema = Schema.Struct({
  format: Schema.optionalKey(Schema.String),
  language: Schema.optionalKey(Schema.String),
  model: Schema.optionalKey(Schema.String),
  provider: Schema.optionalKey(Schema.String),
  text: Schema.String,
  voice: Schema.optionalKey(Schema.String),
  // A chain entry's provider settings, under the name the voice worker passes them.
  settings: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
  words: Schema.optionalKey(Schema.Boolean),
});
export type SpeakRequest = typeof SpeakRequestSchema.Type;

const SpeakAnswerSchema = Schema.Struct({
  audio_base64: Schema.String,
  characters_billed: optional(Schema.Int),
  duration_secs: optional(Schema.Finite),
  mime: Schema.String,
  model: Schema.String,
  provider: Schema.String,
  voice: optional(Schema.String),
  words: optional(
    Schema.Array(
      Schema.Struct({
        end: Schema.Finite,
        start: Schema.Finite,
        text: Schema.String,
      })
    )
  ),
});
export type SpeakAnswer = typeof SpeakAnswerSchema.Encoded;

export const routerSpeak = defineFunction({
  description: "Text to speech through the model router (iii's llm-router).",
  id: "router::speak",
  input: SpeakRequestSchema,
  output: SpeakAnswerSchema,
});

// iii's voice worker: one preset, and the whole settings record (for a language's preset).
export const presetsGet = defineFunction({
  description: "One speech preset (iii's voice worker).",
  id: "voice::presets::get",
  input: Schema.Struct({ id: Schema.String }),
  output: Schema.Unknown,
});
export const voiceSettingsGet = defineFunction({
  description: "The speech settings record (iii's voice worker).",
  id: "voice::settings::get",
  input: Schema.Struct({}),
  output: Schema.Unknown,
});

// iii's storage worker (https://github.com/iii-hq/workers/tree/main/storage). A clip goes in
// with putObject, which every kind of bucket takes (a worker bucket has no signed addresses);
// one call carries at most 10 MiB.
export const putObject = defineFunction({
  description: "Store an object (iii's storage worker).",
  id: "storage::putObject",
  input: Schema.Struct({
    body_base64: Schema.String,
    bucket: Schema.String,
    content_type: Schema.String,
    key: Schema.String,
  }),
  output: Schema.Struct({ size: Schema.optionalKey(Schema.Int) }),
});
export const headObject = defineFunction({
  description: "An object's size and type (iii's storage worker).",
  id: "storage::headObject",
  input: Schema.Struct({ bucket: Schema.String, key: Schema.String }),
  output: Schema.Struct({ size: Schema.Int }),
});
export const deleteObject = defineFunction({
  description: "Delete an object (iii's storage worker).",
  id: "storage::deleteObject",
  input: Schema.Struct({ bucket: Schema.String, key: Schema.String }),
  output: Schema.Unknown,
});

/** Most bytes one putObject call carries. */
export const MAX_CLIP_BYTES = 10 * 1024 * 1024;
