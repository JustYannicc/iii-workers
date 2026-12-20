// Every setting has a default, a label and a sentence for the console. Where the models live and
// which Python runs sherpa-onnx belong to the machine (machine.ts), never to a setting.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

/** Supertonic 3 (31 languages, German among them) and Piper's German Thorsten. */
export const FIRST_MODELS = [
  "sherpa-onnx-supertonic-3-tts-int8-2026-05-11",
  "vits-piper-de_DE-thorsten-medium",
];

export const settings = defineSettings({
  description:
    "Choose which local voice models to keep and how hard they may work.",
  schema: Schema.Struct({
    defaultModel: Schema.String.annotate({
      description:
        "The model a request without one is spoken with; it must be installed.",
      title: "Default model",
    }).pipe(
      Schema.withDecodingDefaultKey(Effect.succeed(FIRST_MODELS[0] ?? ""))
    ),
    installOnStart: Schema.Array(Schema.String)
      .annotate({
        description:
          "Models installed when the worker starts and finds them missing, by id from provider::sherpa::models::list.",
        title: "Models to install at start",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(FIRST_MODELS))),
    keepLoaded: Schema.Int.check(Schema.isBetween({ maximum: 16, minimum: 1 }))
      .annotate({
        description:
          "How many models stay in memory between requests; each takes about its download size or more.",
        title: "Models kept loaded",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(2))),
    threads: Schema.Int.check(Schema.isBetween({ maximum: 64, minimum: 1 }))
      .annotate({
        description:
          "Processor threads one request may use. More speaks sooner until the processor is full.",
        title: "Threads per request",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(4))),
    waitSeconds: Schema.Int.check(
      Schema.isBetween({ maximum: 600, minimum: 0 })
    )
      .annotate({
        description:
          "How long models::install waits for an install before answering status working.",
        title: "Install wait (seconds)",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(20))),
  }),
});
