/* oxlint-disable max-classes-per-file -- the contracts' typed failures read best beside the contracts. */
// What the worker offers, under the ids llm-router calls a speech provider by
// (`provider::<id>::speak`, `::voices`, `::refresh_models`, `::on_router_ready`). Callers use
// `router::speak` and `router::voices::list`; these are the backend behind them. The router sends
// `null` for what its caller left out, so every optional field takes `null` too.
import * as Schema from "effect/Schema";
import { defineFunction } from "iii-effect/contract";

/** The provider id the router knows this worker by. */
export const PROVIDER_ID = "edge";
/** The one model: Edge's online voices. */
export const MODEL_ID = "edge";

const optional = <S extends Schema.Top>(schema: S) =>
  Schema.optionalKey(Schema.NullOr(schema));

/** Edge refused the request: the token, the address or the request itself. */
export class EdgeRefused extends Schema.TaggedError<EdgeRefused>()(
  "EdgeRefused",
  {
    reason: Schema.String,
    status: Schema.optionalKey(Schema.Int),
  }
) {
  override get message() {
    return `Edge refused the connection: ${this.reason}`;
  }
}

/** Edge could not be reached, or did not finish, after the retries. */
export class EdgeUnavailable extends Schema.TaggedError<EdgeUnavailable>()(
  "EdgeUnavailable",
  {
    reason: Schema.String,
  }
) {
  override get message() {
    return `Edge did not answer: ${this.reason}`;
  }
}

/** Edge finished the request without audio: the voice cannot say this text. */
export class NoAudio extends Schema.TaggedError<NoAudio>()("NoAudio", {
  reason: Schema.String,
}) {
  override get message() {
    return `Edge sent no audio: ${this.reason}`;
  }
}

/** The voice is not one Edge offers now; Edge would answer with another voice in its place. */
export class UnknownVoice extends Schema.TaggedError<UnknownVoice>()(
  "UnknownVoice",
  {
    reason: Schema.String,
    voice: Schema.String,
  }
) {
  override get message() {
    return `${this.voice} is not an Edge voice: ${this.reason}`;
  }
}

/** The request cannot be spoken as asked: empty text, a speed Edge does not do, another model. */
export class InvalidSpeech extends Schema.TaggedError<InvalidSpeech>()(
  "InvalidSpeech",
  {
    reason: Schema.String,
  }
) {
  override get message() {
    return `Cannot speak this: ${this.reason}`;
  }
}

export const SpeakInput = Schema.Struct({
  format: optional(
    Schema.String.annotate({
      description:
        "mp3 (default) or opus (Ogg/Opus). Edge offers no PCM: wav and pcm16 are answered as mp3, which mime says.",
    })
  ),
  language: optional(
    Schema.String.annotate({
      description:
        "BCP-47 language, such as en or de-CH; picks the voice when voice is absent.",
    })
  ),
  model: optional(
    Schema.String.annotate({ description: `Always ${MODEL_ID}, or absent.` })
  ),
  speed: optional(
    Schema.Finite.annotate({
      description:
        "Speaking-rate multiplier from 0.5 to 2; 1 is the voice's own pace.",
    })
  ),
  text: Schema.String.annotate({ description: "What to say. Never logged." }),
  voice: optional(
    Schema.String.annotate({
      description:
        "An Edge voice id from provider::edge::voices, such as en-US-AndrewNeural.",
    })
  ),
  words: optional(
    Schema.Boolean.annotate({
      description: "Also return when each word of the text is spoken.",
    })
  ),
});

export const Word = Schema.Struct({
  end: Schema.Finite.annotate({
    description: "Seconds from the start of the audio.",
  }),
  start: Schema.Finite.annotate({
    description: "Seconds from the start of the audio.",
  }),
  text: Schema.String.annotate({
    description: "The word as the input text has it.",
  }),
});

export const SpeakOutput = Schema.Struct({
  audio_base64: Schema.String,
  characters_billed: Schema.Int.annotate({
    description: "Always 0: Edge's voices cost nothing.",
  }),
  duration_secs: Schema.Finite.annotate({
    description: "How long the audio plays, read from the audio itself.",
  }),
  mime: Schema.String.annotate({
    description: "audio/mpeg or audio/ogg; codecs=opus.",
  }),
  model: Schema.String,
  voice: Schema.String.annotate({ description: "The Edge voice that spoke." }),
  words: Schema.optionalKey(
    Schema.Array(Word).annotate({
      description:
        "One per word of the text split on whitespace, in order, when words was asked for.",
    })
  ),
});

export const speak = defineFunction({
  description:
    "Text to speech in Microsoft Edge's online voices, behind router::speak: text and an Edge voice in, base64 audio out with its exact duration and, when asked, the time of each word.",
  error: Schema.Union([
    EdgeRefused,
    EdgeUnavailable,
    NoAudio,
    UnknownVoice,
    InvalidSpeech,
  ]),
  id: "provider::edge::speak",
  takesMore: "iii's llm-router calls it, and a new one may send more.",
  input: SpeakInput,
  output: SpeakOutput,
  // Not read-only: every call sends the caller's text to Microsoft, which a read-only grant
  // should not hand out. It costs nothing and reaches no person, as a model call through the
  // router does not, so it acts in nobody else's name.
  onBehalf: "nobody_else",
});

export const Voice = Schema.Struct({
  description: Schema.optionalKey(Schema.String),
  gender: Schema.optionalKey(
    Schema.String.annotate({ description: "female or male, as Edge says." })
  ),
  id: Schema.String.annotate({
    description: "What speak's voice takes, such as en-US-AndrewNeural.",
  }),
  languages: Schema.Array(Schema.String).annotate({
    description: "BCP-47 locales, such as en-US.",
  }),
  name: Schema.String,
});

export const voices = defineFunction({
  description:
    "The voices Microsoft Edge offers now, behind router::voices::list, narrowed to a language (en matches en-US and en-GB).",
  error: Schema.Union([EdgeRefused, EdgeUnavailable]),
  id: "provider::edge::voices",
  input: Schema.Struct({
    language: optional(
      Schema.String.annotate({ description: "BCP-47 language or locale." })
    ),
    model: optional(
      Schema.String.annotate({ description: `Always ${MODEL_ID}, or absent.` })
    ),
  }),
  output: Schema.Struct({ voices: Schema.Array(Voice) }),
  readOnly: true,
});

export const refreshModels = defineFunction({
  description:
    "Reads Edge's voice list again and tells llm-router the languages its model speaks (router::models::reconcile). The router calls it.",
  error: Schema.Union([EdgeRefused, EdgeUnavailable]),
  id: "provider::edge::refresh_models",
  takesMore: "iii's llm-router calls it, and a new one may send more.",
  input: Schema.Struct({}),
  internal: true,
  // It changes only what the router lists for this provider.
  onBehalf: "nobody_else",
  output: Schema.Struct({ count: Schema.Int, ok: Schema.Boolean }),
});

export const onRouterReady = defineFunction({
  description:
    "Registers with llm-router again each time it starts. The target of this worker's observer of router::on-ready.",
  id: "provider::edge::on_router_ready",
  takesMore: "The engine adds its own fields to what an observer gets.",
  input: Schema.Struct({}),
  internal: true,
  onBehalf: "nobody_else",
  output: Schema.Struct({ ok: Schema.Boolean }),
});
