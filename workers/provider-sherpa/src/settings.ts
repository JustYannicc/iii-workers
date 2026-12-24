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
        "The installed model that speaks when a request does not name one.",
      title: "Default model",
    }).pipe(
      Schema.withDecodingDefaultKey(Effect.succeed(FIRST_MODELS[0] ?? ""))
    ),
    installOnStart: Schema.Array(Schema.String)
      .annotate({
        description:
          "The models to install when the worker starts and finds them missing, by their IDs in the list of available models.",
        title: "Models to install at start",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(FIRST_MODELS))),
    keepLoaded: Schema.Int.check(Schema.isBetween({ maximum: 16, minimum: 1 }))
      .annotate({
        description:
          "How many models stay in memory between requests, each taking about its download size or more.",
        title: "Models kept loaded",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(2))),
    liveSeconds: Schema.Finite.check(
      Schema.isBetween({ maximum: 10, minimum: 0.3 })
    )
      .annotate({
        description:
          "How much new speech to wait for before the text shown so far is updated, with less showing words sooner but keeping the processor busier.",
        title: "Live text step (seconds)",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(0.8))),
    threads: Schema.Int.check(Schema.isBetween({ maximum: 64, minimum: 1 }))
      .annotate({
        title: "Threads per request",
        description:
          "How many processor threads one request may use, with more answering sooner until the processor is full.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(4))),
    waitSeconds: Schema.Int.check(
      Schema.isBetween({ maximum: 600, minimum: 0 })
    )
      .annotate({
        description:
          "How long a call waits for a model to be installed before answering that it is still being worked on.",
        title: "Install wait (seconds)",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(20))),
  }),
});
