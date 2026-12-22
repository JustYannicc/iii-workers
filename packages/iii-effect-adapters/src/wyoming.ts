// Home Assistant is the Wyoming client. Only voice chooses a model, applies
// the dictionary or walks a fallback chain.
import type { Buffer } from "node:buffer";

import { Effect, Schema } from "effect";
import { call } from "iii-effect";
import { defineFunction } from "iii-effect/contract";

import { audioEvents, recording } from "./wyoming-audio.ts";
import { event, request } from "./wyoming-wire.ts";

const Language = Schema.Struct({
  speak: Schema.optionalKey(Schema.NonEmptyString),
  transcribe: Schema.optionalKey(
    Schema.Struct({ final: Schema.NonEmptyString })
  ),
});
const Entry = Schema.Struct({
  model: Schema.NonEmptyString,
  where: Schema.optionalKey(Schema.Literals(["engine", "device"])),
});
const Settings = Schema.Struct({
  languages: Schema.Record(Schema.String, Language),
  presets: Schema.Record(
    Schema.String,
    Schema.Struct({ chain: Schema.Array(Entry) })
  ),
});
const settings = defineFunction({
  description: "The voice worker's language and preset assignments.",
  id: "voice::settings::get",
  input: Schema.Struct({}),
  output: Settings,
});
const speak = defineFunction({
  description: "Read literal text with the shared speech settings.",
  id: "voice::speak",
  input: Schema.Struct({
    language: Schema.optionalKey(Schema.String),
    preset: Schema.optionalKey(Schema.String),
    text: Schema.String,
    text_format: Schema.Literal("plain"),
  }),
  output: Schema.Struct({
    audio_base64: Schema.String,
    mime: Schema.Literal("audio/wav"),
  }),
});
const transcribe = defineFunction({
  description: "Transcribe a complete inline WAV with the voice worker.",
  id: "voice::transcribe",
  input: Schema.Struct({
    audio_base64: Schema.String,
    language: Schema.String,
  }),
  output: Schema.Struct({ text: Schema.String }),
});

// A Wyoming voice names a language's assigned preset, never a raw provider
// voice. A preset can serve several languages, so keep the language in the id.
const catalog = ({ languages, presets }: typeof Settings.Type) => {
  const asr: string[] = [];
  const voices = new Map<string, string>();
  const chains = new Map(Object.entries(presets));
  for (const [language, choice] of Object.entries(languages)) {
    if (choice.transcribe) {
      asr.push(language);
    }
    if (
      choice.speak !== undefined &&
      chains
        .get(choice.speak)
        ?.chain.some((item) => item.where !== "device") === true
    ) {
      voices.set(language, choice.speak);
    }
  }
  return { asr, voices };
};

const program = {
  attribution: { name: "iii", url: "https://iii.dev" },
  description: null,
  installed: true,
  name: "voice",
  version: null,
};
const info = ({ asr, voices }: ReturnType<typeof catalog>) =>
  event("info", {
    asr: asr.length
      ? [{ ...program, models: [{ ...program, languages: asr }] }]
      : [],
    tts: voices.size
      ? [
          {
            ...program,
            supports_synthesize_streaming: false,
            voices: Array.from(voices.keys(), (language) => ({
              ...program,
              languages: [language],
              name: language,
            })),
          },
        ]
      : [],
  });

const invalid = () => [
  event("error", {
    code: "invalid_request",
    text: "Unsupported Wyoming request",
  }),
];
const unavailable = () => [
  event("error", { code: "unavailable", text: "Speech unavailable" }),
];

/** One bounded, already collected Wyoming exchange. No listener or playback. */
export const wyoming = (bytes: Buffer) =>
  Effect.gen(function* exchange() {
    const input = request(bytes);
    if (!input) {
      return invalid();
    }
    const available = catalog(yield* call(settings, {}));
    if (input.type === "describe") {
      return [info(available)];
    }
    if (input.type === "transcribe") {
      const { language, pcm } = input;
      if (language === undefined || !available.asr.includes(language)) {
        return invalid();
      }
      const { text } = yield* call(transcribe, {
        audio_base64: recording(pcm),
        language,
      });
      return [event("transcript", { text })];
    }

    const { voice, text } = input;
    const language = voice?.name ?? voice?.language;
    if (
      available.voices.size === 0 ||
      (voice?.language !== undefined && language !== voice.language)
    ) {
      return invalid();
    }
    const speech = { text, text_format: "plain" as const };
    // Home Assistant can omit the voice. Leave detection and defaults to voice.
    if (language === undefined) {
      const audio = yield* call(speak, speech);
      return audioEvents(audio.audio_base64) ?? unavailable();
    }
    const preset = available.voices.get(language);
    if (preset === undefined) {
      return invalid();
    }
    const audio = yield* call(speak, { ...speech, language, preset });
    return audioEvents(audio.audio_base64) ?? unavailable();
  }).pipe(Effect.catch(() => Effect.succeed(unavailable())));
