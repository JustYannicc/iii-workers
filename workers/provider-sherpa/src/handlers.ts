// The handlers. Each puts the model and what it decided on its invocation's wide event; the text
// spoken or heard never goes there (only its length), nor do the audio's bytes.
import { rm } from "node:fs/promises";
import path from "node:path";

import { Duration, Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { frame } from "./audio.ts";
import {
  modelProgress,
  modelsInstall,
  modelsList,
  modelsRemove,
  onRouterReady,
  refreshModels,
  SherpaFailed,
  speak,
  transcribe,
  voices,
} from "./contracts.ts";
import { Engine } from "./engine.ts";
import type { CatalogEntry } from "./families.ts";
import { Installs } from "./install.ts";
import { Router } from "./router.ts";
import { settings } from "./settings.ts";
import { isInstalled, Models } from "./store.ts";
import { baseOf, chooseVoice, speaks } from "./voices.ts";

const Spoken = Schema.Struct({
  first_audio_ms: Schema.NullOr(Schema.Finite),
  pcm16: Schema.String,
  sample_rate: Schema.Int,
  samples: Schema.Int,
  synthesis_ms: Schema.Finite,
});

/** Supertonic's `lang`: the text's language when it speaks it, else "na", where it decides itself. */
export const supertonicLang = (
  entry: CatalogEntry,
  language?: string | null
) => {
  const base = baseOf(language ?? "");
  if (entry.languages.includes(base)) {
    return base;
  }
  return entry.languages.length > 1 ? "na" : (entry.languages[0] ?? "en");
};

export const speakLive = implement(speak, (input) =>
  Effect.gen(function* speakHandler() {
    const log = yield* EvlogLogger;
    const current = yield* settings.get;
    const model = input.model ?? current.defaultModel;
    log.set({ sherpa: { characters: input.text.length, model } });
    if (input.text.trim() === "") {
      return yield* new SherpaFailed({
        message: "There is no text to speak",
        model,
        reason: "no_text",
      });
    }
    const installed = yield* (yield* Models).installed(model);
    if (installed.entry.family === "parakeet") {
      return yield* new SherpaFailed({
        message: `${model} turns speech into text: use router::transcribe`,
        model,
        reason: "unknown_model",
      });
    }
    const language = input.language ?? undefined;
    const voice = chooseVoice(
      installed.voices,
      input.voice ?? undefined,
      language
    );
    if (voice === undefined) {
      return yield* new SherpaFailed({
        message: `${model} has no voice ${input.voice ?? ""}: provider::sherpa::voices lists them`,
        model,
        reason: "unknown_voice",
      });
    }
    const layout = installed.layoutFor(voice);
    const extra =
      installed.entry.family === "supertonic"
        ? { lang: supertonicLang(installed.entry, language) }
        : {};
    const answer = yield* (yield* Engine).run(
      "speak",
      {
        extra,
        family: layout.family,
        files: layout.files,
        keep: current.keepLoaded,
        key: `${model}|${layout.variant}|${current.threads}`,
        rule_fsts: layout.ruleFsts,
        sid: voice.sid,
        speed: input.speed ?? 1,
        text: input.text,
        threads: current.threads,
      },
      model
    );
    const spoken = yield* Schema.decodeUnknownEffect(Spoken)(answer).pipe(
      Effect.mapError(
        () =>
          new SherpaFailed({
            message: "sherpa-onnx answered without audio",
            model,
            reason: "synthesis_failed",
          })
      )
    );
    const durationSecs = spoken.samples / spoken.sample_rate;
    const framed = frame(
      Buffer.from(spoken.pcm16, "base64"),
      spoken.sample_rate,
      input.format
    );
    log.set({
      sherpa: {
        duration_secs: durationSecs,
        first_audio_ms: spoken.first_audio_ms,
        format: framed.mime,
        real_time_factor: spoken.synthesis_ms / 1000 / durationSecs,
        synthesis_ms: spoken.synthesis_ms,
        voice: voice.id,
        words_asked: input.words === true,
      },
    });
    // sherpa-onnx gives no word timings, so `words` is left out rather than guessed.
    return {
      audio_base64: framed.bytes.toString("base64"),
      duration_secs: durationSecs,
      mime: framed.mime,
      model,
      sample_rate: spoken.sample_rate,
      voice: voice.id,
    };
  })
);

const Heard = Schema.Struct({
  duration_secs: Schema.Finite,
  segments: Schema.Array(
    Schema.Struct({
      end_secs: Schema.Finite,
      start_secs: Schema.Finite,
      text: Schema.String,
    })
  ),
  transcription_ms: Schema.Finite,
});

export const transcribeLive = implement(transcribe, (input) =>
  Effect.gen(function* transcribeHandler() {
    const log = yield* EvlogLogger;
    const models = yield* Models;
    const wanted = input.model ?? undefined;
    const installed =
      wanted === undefined
        ? (yield* models.all).find((one) => one.entry.family === "parakeet")
        : yield* models.installed(wanted);
    if (installed === undefined) {
      return yield* new SherpaFailed({
        message:
          "No speech-to-text model is installed: provider::sherpa::models::list with family parakeet lists them",
        model: null,
        reason: "not_installed",
      });
    }
    const model = installed.entry.id;
    log.set({ sherpa: { model } });
    if (installed.entry.family !== "parakeet") {
      return yield* new SherpaFailed({
        message: `${model} speaks: use router::speak`,
        model,
        reason: "unknown_model",
      });
    }
    const { threads } = yield* settings.get;
    const answer = yield* (yield* Engine).run(
      "transcribe",
      {
        audio: input.audio_base64,
        files: installed.layoutFor().files,
        key: `${model}|${threads}`,
        threads,
      },
      model
    );
    const heard = yield* Schema.decodeUnknownEffect(Heard)(answer).pipe(
      Effect.mapError(
        () =>
          new SherpaFailed({
            message: "sherpa-onnx answered without a transcript",
            model,
            reason: "transcription_failed",
          })
      )
    );
    const text = heard.segments.map((segment) => segment.text).join(" ");
    log.set({
      sherpa: {
        characters: text.length,
        duration_secs: heard.duration_secs,
        real_time_factor: heard.transcription_ms / 1000 / heard.duration_secs,
        transcription_ms: heard.transcription_ms,
      },
    });
    return {
      duration_secs: heard.duration_secs,
      model,
      segments: heard.segments,
      text,
    };
  })
);

export const voicesLive = implement(voices, (input) =>
  Effect.gen(function* voicesHandler() {
    const log = yield* EvlogLogger;
    const models = yield* Models;
    const chosen =
      input.model === undefined || input.model === null
        ? yield* models.all
        : [yield* models.installed(input.model)];
    const language = input.language ?? undefined;
    const rows = chosen.flatMap((model) =>
      model.voices
        .filter((voice) => speaks(voice.languages, language))
        .map((voice) => {
          const row = {
            id: voice.id,
            languages: voice.languages,
            model: model.entry.id,
            name: voice.name,
          };
          return voice.gender === undefined
            ? row
            : { ...row, gender: voice.gender };
        })
    );
    log.set({
      sherpa: {
        language: language ?? null,
        models: chosen.length,
        voices: rows.length,
      },
    });
    return { voices: rows };
  })
);

export const modelsListLive = implement(modelsList, (input) =>
  Effect.gen(function* modelsListHandler() {
    const models = yield* Models;
    const installs = yield* Installs;
    const rows = models.catalog
      .filter(
        (entry) =>
          (input.family === undefined ||
            input.family === null ||
            entry.family === input.family) &&
          speaks(entry.languages, input.language ?? undefined)
      )
      .map((entry) => {
        const row = {
          bytes: entry.bytes,
          family: entry.family,
          id: entry.id,
          installed: isInstalled(models.folder, entry.id),
          installing: installs.running(entry.id),
          languages: entry.languages,
          licence: entry.licence,
          notes: entry.notes,
          title: entry.title,
        };
        return entry.quality === undefined
          ? row
          : { ...row, quality: entry.quality };
      })
      .filter(
        (row) =>
          input.installed === undefined ||
          input.installed === null ||
          row.installed === input.installed
      );
    (yield* EvlogLogger).set({ sherpa: { listed: rows.length } });
    return { models: rows };
  })
);

export const modelsInstallLive = implement(modelsInstall, (input) =>
  Effect.gen(function* modelsInstallHandler() {
    const log = yield* EvlogLogger;
    log.set({ sherpa: { model: input.model } });
    const wait = input.wait_seconds ?? (yield* settings.get).waitSeconds;
    const { done, progress } = yield* (yield* Installs).install(
      input.model,
      Duration.seconds(wait)
    );
    log.set({ sherpa: { stage: progress.stage } });
    return {
      ...progress,
      status: done ? ("done" as const) : ("working" as const),
    };
  })
);

export const modelsRemoveLive = implement(modelsRemove, (input) =>
  Effect.gen(function* modelsRemoveHandler() {
    const log = yield* EvlogLogger;
    log.set({ sherpa: { model: input.model } });
    const models = yield* Models;
    const entry = yield* models.entry(input.model);
    const engine = yield* Engine;
    const was = isInstalled(models.folder, entry.id);
    // The model's folder, and what an install that stopped left: its download and staging. Held
    // against installs of the same model while it goes.
    yield* (yield* Installs)
      .removing(
        entry.id,
        Effect.tryPromise({
          catch: () =>
            new SherpaFailed({
              message: `${entry.id}'s files could not all be deleted; check the model folder's permissions`,
              model: entry.id,
              reason: "remove_failed",
            }),
          try: async () => {
            await Promise.all(
              [
                path.join(models.folder, entry.id),
                path.join(models.folder, ".downloads", `${entry.id}.tar.bz2`),
                path.join(
                  models.folder,
                  ".downloads",
                  `${entry.id}.tar.bz2.part`
                ),
                path.join(models.folder, ".staging", entry.id),
              ].map(async (leftover) => {
                await rm(leftover, { force: true, recursive: true });
              })
            );
          },
        })
      )
      .pipe(
        // Whatever was deleted is no longer known or loaded, even when a part failed.
        Effect.ensuring(
          Effect.gen(function* forgetRemoved() {
            yield* models.forget(entry.id);
            yield* engine
              .run("forget", { prefix: `${entry.id}|` }, entry.id)
              .pipe(
                Effect.catch((error) =>
                  Effect.sync(() => {
                    log.set({ sherpa: { forget_failed: error.reason } });
                  })
                )
              );
          })
        )
      );
    yield* (yield* Router).sync.pipe(
      Effect.catch((error) =>
        Effect.sync(() => {
          log.set({ sherpa: { router: error.code } });
        })
      )
    );
    log.set({ sherpa: { removed: was } });
    return { model: entry.id, removed: was };
  })
);

export const refreshModelsLive = implement(refreshModels, () =>
  Effect.gen(function* refreshHandler() {
    const log = yield* EvlogLogger;
    return yield* (yield* Router).sync.pipe(
      Effect.map((count) => ({ count, ok: true })),
      Effect.catch((error) =>
        Effect.sync(() => {
          log.set({ sherpa: { router: error.code } });
          return { count: 0, ok: false };
        })
      )
    );
  })
);

/** The router just started: declare again in the background, and answer at once. */
export const onRouterReadyLive = implement(onRouterReady, () =>
  Effect.gen(function* routerReadyHandler() {
    yield* (yield* Router).declareSoon;
    return { ok: true };
  })
);

export const modelProgressLive = implement(modelProgress, (event) =>
  Effect.succeed(event)
);
