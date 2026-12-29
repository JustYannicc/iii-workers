// The kinds of model this worker runs, as k2-fsa's `tts-models` and `asr-models` releases name them: what a
// release id says about its model (catalog time), and which files of an unpacked bundle sherpa-onnx
// is given (speaking time). Nothing here reads the disk; layout() is handed the bundle's file list.

export type Family = "supertonic" | "kokoro" | "kitten" | "piper" | "parakeet";

/** One downloadable model of the catalog (src/catalog.json, written by scripts/catalog.ts). */
export interface CatalogEntry {
  readonly id: string;
  readonly family: Family;
  readonly title: string;
  /** Languages it speaks: BCP-47, a bare language where the model takes any region. */
  readonly languages: readonly string[];
  readonly licence: string;
  readonly notes: string;
  /** Piper's own grade, from its name: x_low, low, medium or high. */
  readonly quality?: string;
  readonly bytes: number;
  /** Of the release's bundle, or of the list of `files`. */
  readonly sha256: string;
  /** The release's bundle, or the folder `files` are in. */
  readonly url: string;
  /** The model's files, for one that is fetched file by file and not as a bundle. */
  readonly files?: readonly ModelFile[];
}

/** One file of a model, by its path in the model's folder. */
export interface ModelFile {
  readonly path: string;
  readonly bytes: number;
  readonly sha256: string;
}

export type Described = Omit<
  CatalogEntry,
  "id" | "bytes" | "files" | "sha256" | "url"
>;

/** Supertonic 3's languages, as its README and sherpa-onnx's `lang` list name them. */
export const SUPERTONIC_3_LANGUAGES = [
  "ar",
  "bg",
  "cs",
  "da",
  "de",
  "el",
  "en",
  "es",
  "et",
  "fi",
  "fr",
  "hi",
  "hr",
  "hu",
  "id",
  "it",
  "ja",
  "ko",
  "lt",
  "lv",
  "nl",
  "pl",
  "pt",
  "ro",
  "ru",
  "sk",
  "sl",
  "sv",
  "tr",
  "uk",
  "vi",
] as const;

/**
 * Kokoro's voice names start with a language letter and a gender letter (`af_heart`: American
 * English, female), as hexgrad's Kokoro-82M names them; espeak-ng reads all but English and
 * Chinese, which have lexicons in the bundle. `lang` is what sherpa-onnx's kokoro `lang` takes.
 */
export const KOKORO_LANGUAGES = {
  a: { lang: "", language: "en-US" },
  b: { lang: "", language: "en-GB" },
  e: { lang: "es", language: "es" },
  f: { lang: "fr-fr", language: "fr" },
  h: { lang: "hi", language: "hi" },
  i: { lang: "it", language: "it" },
  j: { lang: "ja", language: "ja" },
  p: { lang: "pt-br", language: "pt-BR" },
  z: { lang: "", language: "zh-CN" },
} satisfies Readonly<
  Record<string, { readonly language: string; readonly lang: string }>
>;

/** Parakeet TDT 0.6b v3's languages, which Ultra shares; it recognises them by itself. */
export const PARAKEET_LANGUAGES = [
  "bg",
  "cs",
  "da",
  "de",
  "el",
  "en",
  "es",
  "et",
  "fi",
  "fr",
  "hr",
  "hu",
  "it",
  "lt",
  "lv",
  "mt",
  "nl",
  "pl",
  "pt",
  "ro",
  "ru",
  "sk",
  "sl",
  "sv",
  "uk",
] as const;

const precision = (id: string) => {
  if (/-int8\b/u.test(id)) {
    return "int8";
  }
  return /-fp16\b/u.test(id) ? "fp16" : "fp32";
};

const PIPER =
  /^vits-piper-(?<lang>[a-z]{2,3})(?:_(?<region>[A-Z]{2}))?-(?<rest>.+)$/u;
const PIPER_QUALITY = /-(?<quality>x_low|low|medium|high)(?:-int8|-fp16)?$/u;

/** What each Kokoro release speaks, and its voices as its notes put them. */
const kokoroKind = (kind: string) => {
  switch (kind) {
    case "en-v0_19": {
      return { languages: ["en-US", "en-GB"], voices: "11 English voices" };
    }
    case "multi-lang-v1_1": {
      return {
        languages: ["en-US", "zh-CN"],
        voices: "103 voices, most of them Chinese",
      };
    }
    default: {
      return {
        languages: Object.values(KOKORO_LANGUAGES).map(
          (entry) => entry.language
        ),
        voices:
          "54 voices, the languages other than English and Chinese read through espeak-ng",
      };
    }
  }
};

/** A Kokoro release id's model, by the kind its id names. */
const describeKokoro = (id: string, kind: string): Described => {
  const { languages, voices } = kokoroKind(kind);
  const version = kind.replace(/^.*v/u, "v").replace("_", ".");
  return {
    family: "kokoro",
    languages,
    licence: "Apache-2.0",
    notes: `Kokoro ${version}, ${precision(id)}: natural English; ${voices}.`,
    title: `Kokoro ${version}`,
  };
};

/** A Piper release id's model, from the parts of its name. */
const describePiper = (
  id: string,
  parts: Partial<Record<string, string>>
): Described => {
  const quality = PIPER_QUALITY.exec(id)?.groups?.quality;
  const language =
    parts.region === undefined
      ? (parts.lang ?? "")
      : `${parts.lang ?? ""}-${parts.region}`;
  const voice = (parts.rest ?? "").replace(PIPER_QUALITY, "");
  const described: Described = {
    family: "piper",
    languages: [language],
    licence: "Per voice: the MODEL_CARD in its bundle",
    notes: `Piper voice ${voice}, ${quality ?? "ungraded"}, ${precision(id)}: one language, usually one speaker.`,
    title: `Piper ${language} ${voice}`,
  };
  return quality === undefined ? described : { ...described, quality };
};

/** What a release id says about its model, or undefined for a kind this worker does not run. */
export const describe = (id: string): Described | undefined => {
  if (id.startsWith("sherpa-onnx-supertonic-3-tts-")) {
    return {
      family: "supertonic",
      languages: SUPERTONIC_3_LANGUAGES,
      licence: "OpenRAIL-M",
      notes: `Supertonic 3, ${precision(id)}: 31 languages, 10 voices (F1-F5, M1-M5), fast on a CPU. Says a text in one piece.`,
      title: "Supertonic 3",
    };
  }
  if (id.startsWith("sherpa-onnx-supertonic-tts-")) {
    return {
      family: "supertonic",
      languages: ["en"],
      licence: "OpenRAIL-M",
      notes: `Supertonic (first release), ${precision(id)}: English only.`,
      title: "Supertonic",
    };
  }
  const kokoro =
    /^kokoro-(?:int8-)?(?<kind>en-v0_19|multi-lang-v1_0|multi-lang-v1_1)$/u.exec(
      id
    )?.groups?.kind;
  if (kokoro !== undefined) {
    return describeKokoro(id, kokoro);
  }
  if (/^kitten-(?:nano|micro|mini)-en-v0_\d/u.test(id)) {
    return {
      family: "kitten",
      languages: ["en-US"],
      licence: "Apache-2.0",
      notes: `KittenTTS, ${precision(id)}: a very small English model with 8 voices.`,
      title: `Kitten ${id.split("-")[1] ?? ""} ${id.replace(/^.*-v/u, "v").replace(/-.*$/u, "").replace("_", ".")}`,
    };
  }
  if (id === "sherpa-onnx-nemo-parakeet-tdt-0.6b-ultra-int8") {
    return {
      family: "parakeet",
      languages: PARAKEET_LANGUAGES,
      licence: "CC-BY-4.0",
      notes: `Speech to text. Moondream's Parakeet Ultra, ${precision(id)}: 25 languages, recognised by itself, with punctuation.`,
      title: "Parakeet Ultra",
    };
  }
  const piper = PIPER.exec(id)?.groups;
  if (piper !== undefined) {
    return describePiper(id, piper);
  }
  return undefined;
};

/** What sherpa-onnx is given for one model: its family's fields, by path, and rule FSTs. */
export interface Layout {
  readonly family: "vits" | "kokoro" | "kitten" | "supertonic" | "parakeet";
  readonly files: Readonly<Record<string, string>>;
  readonly ruleFsts: string;
  /** The ONNX file whose metadata names the speakers, when the family keeps them there. */
  readonly metadata: string | undefined;
  /** What tells two loads of one model apart (Kokoro's `lang` and English lexicon), for a cache key. */
  readonly variant: string;
}

/** Which of Kokoro's English lexicons a voice reads with: British for its `b` voices, else American. */
export type English = "gb" | "us";

const pick = (files: readonly string[], test: RegExp) =>
  files.find((file) => test.test(file));

const join = (dir: string, file: string | undefined) =>
  file === undefined ? "" : `${dir}/${file}`;

/**
 * The files of an unpacked bundle `dir` (`files` are its top-level entries), as sherpa-onnx's
 * Python config names them. A Kokoro voice of a language espeak-ng reads takes its `lang`, and
 * one English lexicon beside the others, as sherpa-onnx's examples give it: two would disagree.
 */
export const layout = (
  family: Family,
  dir: string,
  files: readonly string[],
  kokoroLang = "",
  english: English = "us"
): Layout => {
  const onnx = pick(files, /\.onnx$/u);
  const espeak = files.includes("espeak-ng-data")
    ? `${dir}/espeak-ng-data`
    : "";
  switch (family) {
    case "supertonic": {
      return {
        family: "supertonic",
        files: {
          duration_predictor: join(
            dir,
            pick(files, /^duration_predictor.*\.onnx$/u)
          ),
          text_encoder: join(dir, pick(files, /^text_encoder.*\.onnx$/u)),
          tts_json: join(dir, pick(files, /^tts\.json$/u)),
          unicode_indexer: join(dir, pick(files, /^unicode_indexer.*\.bin$/u)),
          vector_estimator: join(
            dir,
            pick(files, /^vector_estimator.*\.onnx$/u)
          ),
          vocoder: join(dir, pick(files, /^vocoder.*\.onnx$/u)),
          voice_style: join(dir, pick(files, /^voice.*\.bin$/u)),
        },
        metadata: undefined,
        ruleFsts: "",
        variant: "",
      };
    }
    case "kokoro": {
      const otherEnglish =
        english === "gb" ? "lexicon-us-en.txt" : "lexicon-gb-en.txt";
      const lexicons = files
        .filter(
          (file) => /^lexicon-.*\.txt$/u.test(file) && file !== otherEnglish
        )
        .toSorted()
        .map((file) => `${dir}/${file}`);
      return {
        family: "kokoro",
        files: {
          data_dir: espeak,
          dict_dir: files.includes("dict") ? `${dir}/dict` : "",
          lang: kokoroLang,
          lexicon: lexicons.join(","),
          model: join(dir, onnx),
          tokens: join(dir, pick(files, /^tokens\.txt$/u)),
          voices: join(dir, pick(files, /^voices\.bin$/u)),
        },
        metadata: join(dir, onnx),
        ruleFsts: files
          .filter((file) => file.endsWith("-zh.fst"))
          .toSorted()
          .map((file) => `${dir}/${file}`)
          .join(","),
        variant: `${kokoroLang}|${english}`,
      };
    }
    case "kitten": {
      return {
        family: "kitten",
        files: {
          data_dir: espeak,
          model: join(dir, onnx),
          tokens: join(dir, pick(files, /^tokens\.txt$/u)),
          voices: join(dir, pick(files, /^voices\.bin$/u)),
        },
        metadata: join(dir, onnx),
        ruleFsts: "",
        variant: "",
      };
    }
    case "piper": {
      return {
        family: "vits",
        files: {
          data_dir: espeak,
          model: join(dir, onnx),
          tokens: join(dir, pick(files, /^tokens\.txt$/u)),
        },
        metadata: join(dir, onnx),
        ruleFsts: "",
        variant: "",
      };
    }
    case "parakeet": {
      return {
        family: "parakeet",
        files: {
          decoder: join(dir, pick(files, /^decoder.*\.onnx$/u)),
          encoder: join(dir, pick(files, /^encoder.*\.onnx$/u)),
          joiner: join(dir, pick(files, /^joiner.*\.onnx$/u)),
          tokens: join(dir, pick(files, /^tokens\.txt$/u)),
        },
        metadata: undefined,
        ruleFsts: "",
        variant: "",
      };
    }
    default: {
      return family satisfies never;
    }
  }
};
