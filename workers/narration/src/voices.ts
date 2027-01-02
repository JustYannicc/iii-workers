// How a request becomes a chain of voices: a preset of iii's voice worker, read as that worker
// keeps it, a language's preset as it matches languages, or one voice the caller names. A voice
// worker without presets is told apart from one without the preset asked for.
import { Effect, Option, Schema } from "effect";
import { call } from "iii-effect";
import type { CallFailed, IIIWorker } from "iii-effect";

import { presetsGet, voiceSettingsGet } from "./callees.ts";
import { NarrationRefused } from "./contracts.ts";
import type { Placement } from "./words.ts";

/**
 * One voice of a chain, as the voice worker keeps it: a model and a voice name, the provider's
 * own settings, and where it renders (`device`: on a client, which the engine skips).
 */
export const EntrySchema = Schema.Struct({
  model: Schema.String,
  settings: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
  voice: Schema.optionalKey(Schema.String),
  where: Schema.optionalKey(Schema.Literals(["engine", "device"])),
});
export type Entry = typeof EntrySchema.Type;

/** What voice::presets::get answers: the preset, flattened beside its id and languages. */
const PresetSchema = Schema.Struct({
  chain: Schema.Array(EntrySchema).check(Schema.isMinLength(1)),
  fallback: Schema.optionalKey(Schema.Literals(["chain", "fail"])),
  tags: Schema.optionalKey(
    Schema.Struct({
      placement: Schema.Literals(["clause", "sentence"]),
      tag: Schema.String,
    })
  ),
});

/** What voice::settings::get answers, as far as a language's preset goes. */
const SettingsSchema = Schema.Struct({
  default_language: Schema.optionalKey(Schema.String),
  languages: Schema.optionalKey(
    Schema.Record(
      Schema.String,
      Schema.Struct({ speak: Schema.optionalKey(Schema.String) })
    )
  ),
});

/** What a batch renders with: the voices to try in order, and whether to try past the first. */
export interface Resolution {
  readonly usedDefaultLanguage?: boolean;
  readonly preset: string | null;
  readonly chain: readonly Entry[];
  readonly fallback: "chain" | "fail";
  readonly tag?: { readonly tag: string; readonly placement: Placement };
}

const refused = (reason: NarrationRefused["reason"], message: string) =>
  new NarrationRefused({ message, reason });

const NEWER_VOICE =
  "presets need a voice worker with presets (voice::presets::get); give voice and model instead";

/** A failed call to the voice worker: missing, no such preset, or the worker failing. */
const fromVoice = (failed: CallFailed) => {
  if (failed.code === "function_not_found") {
    return refused("presets_unavailable", NEWER_VOICE);
  }
  return /no preset/iu.test(failed.message)
    ? refused("unknown_preset", failed.message.slice(0, 400))
    : refused(
        "unavailable",
        `the voice worker answered ${failed.code}: ${failed.message}`.slice(
          0,
          400
        )
      );
};

const decodePreset = Schema.decodeUnknownOption(PresetSchema);
const decodeSettings = Schema.decodeUnknownOption(SettingsSchema);

const presetNamed = (id: string) =>
  Effect.gen(function* readPreset() {
    const answer = yield* call(presetsGet, { id }).pipe(
      Effect.mapError(fromVoice)
    );
    const found = decodePreset(answer);
    if (Option.isNone(found)) {
      return yield* refused(
        "unknown_preset",
        `the voice worker's preset ${JSON.stringify(id)} does not read as a chain of voices`
      );
    }
    const { chain, fallback, tags } = found.value;
    const resolution: Resolution = {
      chain,
      fallback: fallback ?? "chain",
      preset: id,
    };
    return tags === undefined ? resolution : { ...resolution, tag: tags };
  });

const primary = (tag: string) => (tag.split("-")[0] ?? tag).toLowerCase();

/**
 * The language key a tag finds, as the voice worker matches it: the same tag in any case, else
 * the same primary language (`en-GB` finds `en`, `en` finds a lone `en-US`).
 */
export const matchLanguage = (keys: readonly string[], tag: string) => {
  const wanted = tag.trim();
  return wanted === ""
    ? undefined
    : (keys.find((key) => key.toLowerCase() === wanted.toLowerCase()) ??
        keys.find((key) => primary(key) === primary(wanted)));
};

/** The preset the settings record names for a language, else for its default language. */
const presetOfLanguage = (language: string) =>
  Effect.gen(function* readLanguage() {
    const record = yield* call(voiceSettingsGet, {}).pipe(
      Effect.mapError(fromVoice)
    );
    const settings = Option.getOrUndefined(decodeSettings(record));
    const languages = settings?.languages ?? {};
    const speaking = Object.keys(languages).filter(
      (key) => (languages[key]?.speak ?? "") !== ""
    );
    const match = matchLanguage(speaking, language);
    const key =
      match ??
      // The default only as the voice worker takes it: exactly a language with a preset.
      speaking.find((given) => given === settings?.default_language);
    const chosen = key === undefined ? undefined : languages[key]?.speak;
    if (chosen === undefined) {
      return yield* refused(
        "no_voice",
        `the voice worker's settings name no preset for ${language}; give preset or voice`
      );
    }
    return { chosen, usedDefaultLanguage: match === undefined };
  });

/** The chain a request renders with. */
export const resolve = (request: {
  readonly preset?: string;
  readonly voice?: string;
  readonly model?: string;
  readonly language?: string;
}): Effect.Effect<Resolution, NarrationRefused, IIIWorker> => {
  if (request.preset !== undefined && request.voice !== undefined) {
    return Effect.fail(refused("bad_input", "give preset or voice, not both"));
  }
  if (request.model !== undefined && request.voice === undefined) {
    return Effect.fail(
      refused(
        "bad_input",
        "model goes with voice; a preset names its own models"
      )
    );
  }
  if (request.voice !== undefined) {
    // One voice the caller chose: nothing to fall back to.
    return Effect.succeed({
      chain: [{ model: request.model ?? "", voice: request.voice }],
      fallback: "fail",
      preset: null,
    });
  }
  if (request.preset !== undefined) {
    return presetNamed(request.preset);
  }
  if (request.language !== undefined) {
    return presetOfLanguage(request.language).pipe(
      Effect.flatMap(({ chosen, usedDefaultLanguage }) =>
        presetNamed(chosen).pipe(
          Effect.map((preset) => ({ ...preset, usedDefaultLanguage }))
        )
      )
    );
  }
  return Effect.fail(
    refused("no_voice", "give preset, voice (with model), or language")
  );
};
