/* oxlint-disable no-redeclare -- a schema and its type share one name, as Effect schemas do */
// What the worker offers. llm-router calls provider::sherpa::speak for router::speak and
// provider::sherpa::transcribe for router::transcribe; voices and
// the models (::models::*) are for people, agents and a router that lists providers' voices. Model ids are
// the names of k2-fsa's `tts-models` and `asr-models` releases (the ones every sherpa-onnx app shares); a voice is
// a speaker of a model, by name or number.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

/** Why a call did not work. Callers branch on this, not on the message. */
export const Reason = Schema.Literals([
  "unknown_model",
  "not_installed",
  "unknown_voice",
  "no_text",
  "engine_unavailable",
  "synthesis_failed",
  "invalid_audio",
  "transcription_failed",
  "download_failed",
  "checksum_mismatch",
  "unpack_failed",
  "installing",
  "remove_failed",
  "disk_failed",
]);
export type Reason = typeof Reason.Type;

export class SherpaFailed extends Schema.TaggedError<SherpaFailed>()(
  "SherpaFailed",
  {
    message: Schema.String,
    /** The model the call was about, when it named or chose one. */
    model: Schema.NullOr(Schema.String),
    reason: Reason,
  }
) {}

const ModelId = Schema.String.annotate({
  description:
    "A model id from provider::sherpa::models::list: the release name, such as sherpa-onnx-supertonic-3-tts-int8-2026-05-11",
});

/** A word of the input and when it is said, in seconds from the start of the audio. */
export const Word = Schema.Struct({
  end: Schema.Finite,
  start: Schema.Finite,
  text: Schema.String,
});

export const speak = defineFunction({
  description:
    "Text to speech on a local sherpa-onnx model behind router::speak: text, a model and a voice in, base64 audio out (wav or pcm16; mp3 and opus are answered as wav, said in mime) with its exact length.",
  error: SherpaFailed,
  id: "provider::sherpa::speak",
  input: Schema.Struct({
    format: Schema.optionalKey(
      Schema.NullOr(Schema.String).annotate({
        description:
          "wav (default), pcm16 (16-bit mono little-endian at sample_rate); mp3 and opus are answered as wav",
      })
    ),
    language: Schema.optionalKey(
      Schema.NullOr(Schema.String).annotate({
        description:
          "BCP-47 language of the text; chooses the voice when none is named and Supertonic's reading",
      })
    ),
    model: Schema.optionalKey(
      Schema.NullOr(ModelId).annotate({
        description: "The model; the setting defaultModel when omitted",
      })
    ),
    speed: Schema.optionalKey(
      Schema.NullOr(
        Schema.Finite.check(Schema.isBetween({ maximum: 3, minimum: 0.25 }))
      ).annotate({
        description: "Speaking-rate multiplier; 1.0 is the voice's own pace",
      })
    ),
    text: Schema.String,
    voice: Schema.optionalKey(
      Schema.NullOr(Schema.String).annotate({
        description:
          "A voice of the model, by name or number (provider::sherpa::voices); the first that speaks language when omitted",
      })
    ),
    words: Schema.optionalKey(
      Schema.NullOr(Schema.Boolean).annotate({
        description:
          "Ask for word timings. sherpa-onnx gives none, so the answer never has words",
      })
    ),
  }),
  internal: true,
  output: Schema.Struct({
    audio_base64: Schema.String,
    duration_secs: Schema.Finite.annotate({
      description: "The audio's length, counted from its samples",
    }),
    mime: Schema.String,
    model: Schema.String,
    sample_rate: Schema.Int,
    voice: Schema.String,
    words: Schema.optionalKey(Schema.Array(Word)),
  }),
  readOnly: true,
});

const optionalString = Schema.optionalKey(Schema.NullOr(Schema.String));

export const transcribe = defineFunction({
  description:
    "Speech to text on a local sherpa-onnx model behind router::transcribe: a 16-bit PCM WAV in, its text and one timed segment per word out. Long recordings are read in pieces of up to 30 seconds, cut where it is quiet.",
  error: SherpaFailed,
  id: "provider::sherpa::transcribe",
  input: Schema.Struct({
    audio_base64: Schema.String,
    language: optionalString.annotate({
      description: "Not used: the model recognises the language by itself",
    }),
    mime: optionalString,
    model: Schema.optionalKey(
      Schema.NullOr(ModelId).annotate({
        description:
          "An installed speech-to-text model; the first one when omitted",
      })
    ),
    prompt: optionalString.annotate({
      description: "Not used: the model takes no hints",
    }),
  }),
  internal: true,
  output: Schema.Struct({
    duration_secs: Schema.Finite,
    model: Schema.String,
    segments: Schema.Array(
      Schema.Struct({
        end_secs: Schema.Finite,
        start_secs: Schema.Finite,
        text: Schema.String,
      })
    ),
    text: Schema.String,
  }),
  readOnly: true,
});

export const VoiceRow = Schema.Struct({
  gender: Schema.optionalKey(Schema.Literals(["female", "male"])),
  id: Schema.String.annotate({ description: "What speak's voice takes" }),
  languages: Schema.Array(Schema.String),
  model: Schema.String,
  name: Schema.String,
});

export const voices = defineFunction({
  description:
    "The voices of the installed models, each with its languages and gender: filter by model or language.",
  error: SherpaFailed,
  id: "provider::sherpa::voices",
  input: Schema.Struct({
    language: Schema.optionalKey(Schema.NullOr(Schema.String)),
    model: Schema.optionalKey(Schema.NullOr(ModelId)),
  }),
  output: Schema.Struct({ voices: Schema.Array(VoiceRow) }),
  readOnly: true,
});

export const ModelRow = Schema.Struct({
  bytes: Schema.Int.annotate({ description: "Download size" }),
  family: Schema.Literals([
    "supertonic",
    "kokoro",
    "kitten",
    "piper",
    "parakeet",
  ]),
  id: ModelId,
  installed: Schema.Boolean,
  installing: Schema.Boolean,
  languages: Schema.Array(Schema.String),
  licence: Schema.String,
  notes: Schema.String,
  quality: Schema.optionalKey(Schema.String),
  title: Schema.String,
});

export const modelsList = defineFunction({
  description:
    "The models this worker can run, from k2-fsa's release: which are installed or installing, download size, languages, licence and notes. Filter by language, family or installed.",
  id: "provider::sherpa::models::list",
  input: Schema.Struct({
    family: Schema.optionalKey(
      Schema.NullOr(
        Schema.Literals(["supertonic", "kokoro", "kitten", "piper", "parakeet"])
      )
    ),
    installed: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
    language: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
  output: Schema.Struct({ models: Schema.Array(ModelRow) }),
  readOnly: true,
});

/** Where an install is. */
export const Stage = Schema.Literals([
  "downloading",
  "verifying",
  "unpacking",
  "installed",
  "failed",
]);
export type Stage = typeof Stage.Type;

const Progress = {
  model: Schema.String,
  received_bytes: Schema.Int,
  stage: Stage,
  total_bytes: Schema.Int,
};

export const installDone = Schema.Struct({
  ...Progress,
  status: Schema.Literal("done"),
});
export const installWorking = Schema.Struct({
  ...Progress,
  status: Schema.Literal("working"),
});

export const modelsInstall = defineFunction({
  description:
    "Download a model from k2-fsa's release, check its SHA-256 and unpack it, then tell llm-router. Answers status working after wait_seconds: call again with the same model to join the same install; a broken download resumes.",
  error: SherpaFailed,
  id: "provider::sherpa::models::install",
  input: Schema.Struct({
    model: ModelId,
    wait_seconds: Schema.optionalKey(
      Schema.NullOr(
        Schema.Int.check(Schema.isBetween({ maximum: 600, minimum: 0 }))
      )
    ),
  }),
  // It writes only this worker's own model folder and catalog slice: nobody else's things.
  onBehalf: "nobody_else",
  output: Schema.Union([installDone, installWorking]),
});

export const modelsRemove = defineFunction({
  description:
    "Delete an installed model's files and take it off llm-router's catalog.",
  error: SherpaFailed,
  id: "provider::sherpa::models::remove",
  input: Schema.Struct({ model: ModelId }),
  keeps: "provider::sherpa::models::install downloads the model again.",
  onBehalf: "nobody_else",
  output: Schema.Struct({ model: Schema.String, removed: Schema.Boolean }),
});

export const ModelProgress = Schema.Struct({
  ...Progress,
  message: Schema.NullOr(Schema.String).annotate({
    description: "Why it failed, when stage is failed",
  }),
});

/** `provider::sherpa::on-model-progress`: an install moved on, or ended. */
export const modelProgress = defineFunction({
  description:
    "Raised by provider-sherpa as a model install downloads, verifies, unpacks, and ends installed or failed. Observe it; only provider-sherpa calls it.",
  id: "provider::sherpa::on-model-progress",
  input: ModelProgress,
  output: ModelProgress,
  private: true,
});

export const refreshModels = defineFunction({
  description:
    "Internal: llm-router asks for the provider's models again; this re-declares the installed ones.",
  id: "provider::sherpa::refresh_models",
  takesMore: "iii's llm-router calls it, and a new one may send more.",
  input: Schema.Struct({}),
  internal: true,
  onBehalf: "nobody_else",
  output: Schema.Struct({ count: Schema.Int, ok: Schema.Boolean }),
});

export const onRouterReady = defineFunction({
  description:
    "Internal: registers with llm-router again on every router::on-ready (each router start).",
  id: "provider::sherpa::on_router_ready",
  takesMore: "The engine adds its own fields to what an observer gets.",
  input: Schema.Struct({}),
  internal: true,
  onBehalf: "nobody_else",
  output: Schema.Struct({ ok: Schema.Boolean }),
});
