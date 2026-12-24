import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

export class RecognitionFailed extends Schema.TaggedError<RecognitionFailed>()(
  "RecognitionFailed",
  {
    reason: Schema.Literals([
      "invalid_audio",
      "unsupported_language",
      "unknown_model",
      "unavailable",
      "invalid_response",
      "timeout",
      "busy",
    ]),
  }
) {}

const optional = Schema.optionalKey(Schema.NullOr(Schema.String));

export const transcribe = defineFunction({
  description:
    "Transcribe a mono PCM16 WAV recording through the local speech provider for router::transcribe.",
  error: RecognitionFailed,
  id: "provider::nemo::transcribe",
  takesMore: "iii's llm-router calls it, and a new one may send more.",
  input: Schema.Struct({
    audio_base64: Schema.String,
    language: optional,
    mime: optional,
    model: optional,
    prompt: optional,
  }),
  internal: true,
  onBehalf: "nobody_else",
  output: Schema.Struct({
    duration_secs: Schema.Finite,
    language: Schema.optionalKey(Schema.String),
    model: Schema.String,
    text: Schema.String,
  }),
});

export const onRouterReady = defineFunction({
  description: "Declare this speech provider again when llm-router starts.",
  id: "provider::nemo::on_router_ready",
  takesMore: "The engine adds its own fields to what an observer gets.",
  input: Schema.Struct({}),
  internal: true,
  onBehalf: "nobody_else",
  output: Schema.Struct({ ok: Schema.Boolean }),
});
