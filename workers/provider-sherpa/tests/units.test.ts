import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";

import { test } from "vitest";

import { frame } from "../src/audio.ts";
import { describe, layout } from "../src/families.ts";
import { supertonicLang } from "../src/handlers.ts";
import { machineOf } from "../src/machine.ts";
import { onnxMetadata } from "../src/onnx-meta.ts";
import { CATALOG } from "../src/store.ts";
import { chooseVoice, readVoices } from "../src/voices.ts";
import { modelFolder, onnxWith } from "./harness.ts";

const entry = (id: string) => {
  const found = CATALOG.find((one) => one.id === id);
  assert.ok(found, id);
  return found;
};

test("the catalog holds the shared models by their release names, each with a SHA-256", () => {
  for (const id of [
    "sherpa-onnx-supertonic-3-tts-int8-2026-05-11",
    "kokoro-multi-lang-v1_0",
    "kokoro-int8-multi-lang-v1_0",
    "vits-piper-de_DE-thorsten-medium",
    "kitten-nano-en-v0_8-int8",
  ]) {
    assert.match(entry(id).sha256, /^[0-9a-f]{64}$/u);
    assert.ok(
      entry(id).url.startsWith(
        "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/"
      )
    );
  }
  assert.equal(
    entry("sherpa-onnx-supertonic-3-tts-int8-2026-05-11").languages.length,
    31
  );
  assert.ok(
    entry("sherpa-onnx-supertonic-3-tts-int8-2026-05-11").languages.includes(
      "de"
    )
  );
  assert.deepEqual(entry("vits-piper-de_DE-thorsten-medium").languages, [
    "de-DE",
  ]);
  assert.equal(entry("vits-piper-de_DE-thorsten-medium").quality, "medium");
  assert.equal(new Set(CATALOG.map((one) => one.id)).size, CATALOG.length);
});

test("a release id says its family, or nothing for a kind this worker does not run", () => {
  assert.equal(describe("vits-piper-en_GB-alan-low-int8")?.family, "piper");
  assert.deepEqual(describe("vits-piper-en_GB-alan-low-int8")?.languages, [
    "en-GB",
  ]);
  assert.equal(describe("kokoro-en-v0_19")?.family, "kokoro");
  assert.equal(describe("vits-melo-tts-zh_en"), undefined);
  assert.equal(describe("matcha-icefall-en_US-ljspeech"), undefined);
});

test("a bundle's files become sherpa-onnx's fields for its family", () => {
  const supertonic = layout("supertonic", "/m", [
    "duration_predictor.int8.onnx",
    "text_encoder.int8.onnx",
    "tts.json",
    "unicode_indexer.bin",
    "vector_estimator.int8.onnx",
    "vocoder.int8.onnx",
    "voice.bin",
  ]);
  assert.equal(supertonic.family, "supertonic");
  assert.equal(supertonic.files.vocoder, "/m/vocoder.int8.onnx");
  assert.equal(supertonic.files.voice_style, "/m/voice.bin");
  const kokoro = layout(
    "kokoro",
    "/k",
    [
      "dict",
      "espeak-ng-data",
      "lexicon-gb-en.txt",
      "lexicon-us-en.txt",
      "lexicon-zh.txt",
      "model.onnx",
      "number-zh.fst",
      "tokens.txt",
      "voices.bin",
    ],
    "fr-fr"
  );
  // One English lexicon: American unless the voice is British.
  assert.equal(kokoro.files.lexicon, "/k/lexicon-us-en.txt,/k/lexicon-zh.txt");
  assert.equal(kokoro.variant, "fr-fr|us");
  const british = layout(
    "kokoro",
    "/k",
    ["lexicon-gb-en.txt", "lexicon-us-en.txt", "lexicon-zh.txt"],
    "",
    "gb"
  );
  assert.equal(british.files.lexicon, "/k/lexicon-gb-en.txt,/k/lexicon-zh.txt");
  assert.equal(british.variant, "|gb");
  assert.equal(kokoro.files.lang, "fr-fr");
  assert.equal(kokoro.files.dict_dir, "/k/dict");
  assert.equal(kokoro.ruleFsts, "/k/number-zh.fst");
  const piper = layout("piper", "/p", [
    "MODEL_CARD",
    "de_DE-thorsten-medium.onnx",
    "de_DE-thorsten-medium.onnx.json",
    "espeak-ng-data",
    "tokens.txt",
  ]);
  assert.equal(piper.family, "vits");
  assert.equal(piper.files.model, "/p/de_DE-thorsten-medium.onnx");
  assert.equal(piper.files.data_dir, "/p/espeak-ng-data");
});

test("Supertonic's voices are F1 to F5, then M1 to M5, as its voice.bin stacks them", async () => {
  const voices = await readVoices(
    entry("sherpa-onnx-supertonic-3-tts-int8-2026-05-11"),
    "/m",
    [],
    undefined
  );
  assert.deepEqual(
    voices.map((voice) => `${voice.id}:${voice.sid}:${voice.gender}`),
    [
      "F1:0:female",
      "F2:1:female",
      "F3:2:female",
      "F4:3:female",
      "F5:4:female",
      "M1:5:male",
      "M2:6:male",
      "M3:7:male",
      "M4:8:male",
      "M5:9:male",
    ]
  );
});

test("Kokoro's voices take their language and gender from their names", async ({
  onTestFinished,
}) => {
  const folder = modelFolder(onTestFinished);
  const onnx = path.join(folder, "model.onnx");
  writeFileSync(
    onnx,
    onnxWith({ n_speakers: "3", speaker_names: "af_heart,ff_siwis,zm_yunxi" })
  );
  const voices = await readVoices(
    entry("kokoro-multi-lang-v1_0"),
    folder,
    ["model.onnx"],
    onnx
  );
  assert.deepEqual(
    voices.map(({ gender, id, lang, languages, sid }) => ({
      gender,
      id,
      lang,
      languages,
      sid,
    })),
    [
      {
        gender: "female",
        id: "af_heart",
        lang: "",
        languages: ["en-US"],
        sid: 0,
      },
      {
        gender: "female",
        id: "ff_siwis",
        lang: "fr-fr",
        languages: ["fr"],
        sid: 1,
      },
      {
        gender: "male",
        id: "zm_yunxi",
        lang: "",
        languages: ["zh-CN"],
        sid: 2,
      },
    ]
  );
  // A voice by name, by number, or the first that speaks the language.
  assert.equal(chooseVoice(voices, "FF_SIWIS", undefined)?.sid, 1);
  assert.equal(chooseVoice(voices, "2", undefined)?.id, "zm_yunxi");
  assert.equal(chooseVoice(voices, undefined, "fr-CH")?.id, "ff_siwis");
  assert.equal(chooseVoice(voices, undefined, "de")?.id, "af_heart");
  assert.equal(chooseVoice(voices, "nobody", undefined), undefined);
});

test("a Piper voice is its config's speakers, or the one its name says", async ({
  onTestFinished,
}) => {
  const folder = modelFolder(onTestFinished);
  const single = await readVoices(
    entry("vits-piper-de_DE-thorsten-medium"),
    folder,
    [],
    undefined
  );
  assert.deepEqual(
    single.map((voice) => voice.id),
    ["thorsten"]
  );
  writeFileSync(
    path.join(folder, "de_DE-thorsten_emotional-medium.onnx.json"),
    JSON.stringify({ num_speakers: 2, speaker_id_map: { angry: 1, amused: 0 } })
  );
  const many = await readVoices(
    entry("vits-piper-de_DE-thorsten_emotional-medium"),
    folder,
    ["de_DE-thorsten_emotional-medium.onnx.json"],
    undefined
  );
  assert.deepEqual(
    many.map((voice) => `${voice.id}:${voice.sid}`),
    ["amused:0", "angry:1"]
  );
});

test("ONNX metadata is read past the graph; a file without any gives none", async ({
  onTestFinished,
}) => {
  const folder = modelFolder(onTestFinished);
  const file = path.join(folder, "m.onnx");
  writeFileSync(file, onnxWith({ sample_rate: "24000", speaker_names: "a,b" }));
  const metadata = await onnxMetadata(file);
  assert.equal(metadata.get("speaker_names"), "a,b");
  assert.equal(metadata.get("sample_rate"), "24000");
  const empty = path.join(folder, "empty.onnx");
  writeFileSync(empty, "");
  const none = await onnxMetadata(empty);
  assert.equal(none.size, 0);
});

test("Supertonic reads the text's language when it speaks it, else decides itself", () => {
  const three = entry("sherpa-onnx-supertonic-3-tts-int8-2026-05-11");
  assert.equal(supertonicLang(three, "de-CH"), "de");
  assert.equal(supertonicLang(three, "gsw"), "na");
  assert.equal(supertonicLang(three, null), "na");
  assert.equal(
    supertonicLang(entry("sherpa-onnx-supertonic-tts-int8-2026-03-06"), "de"),
    "en"
  );
});

test("audio is WAV unless pcm16 is asked for", () => {
  const pcm = Buffer.alloc(8);
  const wav = frame(pcm, 22_050, "opus");
  assert.equal(wav.mime, "audio/wav");
  assert.equal(wav.bytes.readUInt32LE(24), 22_050);
  assert.equal(wav.bytes.readUInt32LE(40), 8);
  assert.equal(frame(pcm, 22_050, "pcm16").bytes.length, 8);
  assert.equal(frame(pcm, 22_050, "pcm16").mime, "audio/pcm;rate=22050");
});

test("the machine's environment names the Python and the model folder", () => {
  const machine = machineOf({
    SHERPA_MODELS_DIR: "/srv/models",
    SHERPA_PYTHON: '["uv","run","python"]',
  });
  assert.deepEqual(machine, {
    models: "/srv/models",
    python: ["uv", "run", "python"],
  });
  assert.equal(
    machineOf({ XDG_DATA_HOME: "/data" }).models,
    "/data/provider-sherpa/models"
  );
});
