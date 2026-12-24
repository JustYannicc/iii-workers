// The voices of an installed model, read from its own files: the speaker names sherpa-onnx's
// exports keep in the ONNX metadata (Kokoro, Kitten), Piper's `<voice>.onnx.json`, and
// Supertonic's fixed ten. A voice is what a caller passes as `voice`: its name, or its number.
import { readFile } from "node:fs/promises";

import { Schema } from "effect";

import { KOKORO_LANGUAGES } from "./families.ts";
import type { CatalogEntry } from "./families.ts";
import { onnxMetadata } from "./onnx-meta.ts";

export interface Voice {
  /** What `voice` takes: the speaker's name (its number works too). */
  readonly id: string;
  readonly name: string;
  /** The speaker number sherpa-onnx is given. */
  readonly sid: number;
  readonly languages: readonly string[];
  readonly gender?: "female" | "male";
  /** sherpa-onnx's Kokoro `lang` for a voice espeak-ng reads; empty for the rest. */
  readonly lang: string;
}

type Gender = "female" | "male";

const GENDERS = new Map<string, Gender>([
  ["f", "female"],
  ["m", "male"],
]);

const genderOf = (letter: string | undefined) => GENDERS.get(letter ?? "");

const KOKORO_BY_LETTER = new Map(Object.entries(KOKORO_LANGUAGES));

const voice = (
  fields: Omit<Voice, "gender" | "lang"> & {
    readonly gender?: Gender | undefined;
    readonly lang?: string;
  }
): Voice => {
  const made: Voice = {
    id: fields.id,
    lang: fields.lang ?? "",
    languages: fields.languages,
    name: fields.name,
    sid: fields.sid,
  };
  return fields.gender === undefined
    ? made
    : { ...made, gender: fields.gender };
};

/**
 * Supertonic's ten styles, in sherpa-onnx's order: its voice.bin stacks the style files sorted by
 * name (scripts/supertonic/generate_voices_bin.py), F1 to F5, then M1 to M5.
 */
const supertonic = (entry: CatalogEntry): Voice[] =>
  ["F", "M"].flatMap((letter, half) =>
    [1, 2, 3, 4, 5].map((number) =>
      voice({
        gender: genderOf(letter.toLowerCase()),
        id: `${letter}${number}`,
        languages: entry.languages,
        name: `${letter}${number}`,
        sid: half * 5 + number - 1,
      })
    )
  );

const speakerNames = (metadata: ReadonlyMap<string, string>) =>
  (metadata.get("speaker_names") ?? "")
    .split(",")
    .map((name) => name.trim())
    .filter((name) => name !== "");

const KOKORO_NAME = /^(?<language>[a-z])(?<gender>[fm])_/u;

const kokoro = (entry: CatalogEntry, names: readonly string[]): Voice[] =>
  names.map((name, sid) => {
    const parts = KOKORO_NAME.exec(name)?.groups;
    const known = KOKORO_BY_LETTER.get(parts?.language ?? "");
    return voice({
      gender: genderOf(parts?.gender),
      id: name,
      lang: known?.lang ?? "",
      languages: known === undefined ? entry.languages : [known.language],
      name,
      sid,
    });
  });

const kitten = (entry: CatalogEntry, names: readonly string[]): Voice[] =>
  names.map((name, sid) =>
    voice({
      gender: genderOf(/-(?<g>[fm])$/u.exec(name)?.groups?.g),
      id: name,
      languages: entry.languages,
      name,
      sid,
    })
  );

/** The part of a Piper `<voice>.onnx.json` read here: its speakers by number. */
const PiperConfig = Schema.fromJsonString(
  Schema.Struct({
    speaker_id_map: Schema.optional(
      Schema.NullOr(Schema.Record(Schema.String, Schema.Int))
    ),
  })
);

/** The voice's own name in a Piper id: `vits-piper-de_DE-thorsten-medium` speaks as thorsten. */
const piperName = (id: string) =>
  id
    .replace(/^vits-piper-[^-]+-/u, "")
    .replace(/-(?:x_low|low|medium|high)(?:-int8|-fp16)?$/u, "")
    .replace(/-(?:int8|fp16)$/u, "");

const piper = async (
  entry: CatalogEntry,
  dir: string,
  files: readonly string[]
): Promise<Voice[]> => {
  const json = files.find((file) => file.endsWith(".onnx.json"));
  const config =
    json === undefined
      ? undefined
      : Schema.decodeUnknownSync(PiperConfig)(
          await readFile(`${dir}/${json}`, "utf-8")
        );
  const map = Object.entries(config?.speaker_id_map ?? {}).toSorted(
    ([, a], [, b]) => a - b
  );
  if (map.length <= 1) {
    const name = piperName(entry.id);
    return [voice({ id: name, languages: entry.languages, name, sid: 0 })];
  }
  return map.map(([name, sid]) =>
    voice({ id: name, languages: entry.languages, name, sid })
  );
};

/** The voices of `entry`, installed in `dir` with these top-level `files`. */
export const readVoices = async (
  entry: CatalogEntry,
  dir: string,
  files: readonly string[],
  metadataFile: string | undefined
): Promise<Voice[]> => {
  switch (entry.family) {
    case "supertonic": {
      return supertonic(entry);
    }
    case "piper": {
      return await piper(entry, dir, files);
    }
    case "kokoro":
    case "kitten": {
      const names =
        metadataFile === undefined || metadataFile === ""
          ? []
          : speakerNames(await onnxMetadata(metadataFile));
      return entry.family === "kokoro"
        ? kokoro(entry, names)
        : kitten(entry, names);
    }
    // It listens, so it has no voices.
    case "parakeet": {
      return [];
    }
    default: {
      return entry.family satisfies never;
    }
  }
};

/** The base language of a tag: `de` for `de-DE`. */
export const baseOf = (language: string) =>
  language.toLowerCase().split(/[-_]/u)[0] ?? "";

/** Whether a voice speaks `language` (by its base language), or any language when none is given. */
export const speaks = (languages: readonly string[], language?: string) =>
  language === undefined ||
  language === "" ||
  languages.some((tag) => baseOf(tag) === baseOf(language));

/**
 * The voice a request means: by name or number when it names one; else the first voice that
 * speaks its language; else the model's first voice.
 */
export const chooseVoice = (
  voices: readonly Voice[],
  wanted: string | undefined,
  language: string | undefined
): Voice | undefined => {
  if (wanted !== undefined && wanted !== "") {
    const lower = wanted.toLowerCase();
    return voices.find(
      (candidate) =>
        candidate.id.toLowerCase() === lower || String(candidate.sid) === wanted
    );
  }
  return (
    voices.find((candidate) => speaks(candidate.languages, language)) ??
    voices[0]
  );
};
