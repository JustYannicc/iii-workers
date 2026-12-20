// What a person can change in iii while the worker runs. Every setting has a default, a label
// and a sentence for the console.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

const withDefault = <S extends Schema.Top>(schema: S, value: S["Encoded"]) =>
  schema.pipe(Schema.withDecodingDefaultKey(Effect.succeed(value)));

export const settings = defineSettings({
  description:
    "How narration renders batches: where the files go, how many clips render at once, how long a call waits and how long a batch may take.",
  schema: Schema.Struct({
    bucket: withDefault(
      Schema.String.check(
        Schema.isPattern(/^[a-z0-9][a-z0-9_-]{0,62}$/u)
      ).annotate({
        description:
          "The bucket in iii's storage worker the clips go into, as <job>/<render>-<voice>/<clip>.<ext>. It must exist there.",
        title: "Bucket",
      }),
      "narration"
    ),
    concurrency: withDefault(
      Schema.Int.check(Schema.isBetween({ maximum: 32, minimum: 1 })).annotate({
        description:
          "How many clips of a batch are rendered at once. Lower it when a provider rate-limits.",
        title: "Clips at once",
      }),
      4
    ),
    maxClips: withDefault(
      Schema.Int.check(
        Schema.isBetween({ maximum: 5000, minimum: 1 })
      ).annotate({
        description: "The most clips one batch may have. More are refused.",
        title: "Clips per batch (most)",
      }),
      500
    ),
    speakTimeoutSeconds: withDefault(
      Schema.Finite.check(
        Schema.isBetween({ maximum: 900, minimum: 5 })
      ).annotate({
        description:
          "How long one clip may take at the model router before it counts as failed (billed for all anyone knows).",
        title: "Clip time limit (seconds)",
      }),
      150
    ),
    timeoutMinutes: withDefault(
      Schema.Finite.check(
        Schema.isBetween({ maximum: 240, minimum: 0.01 })
      ).annotate({
        description:
          "The longest a batch may take in all, every voice of the chain included. It fails with timeout after this.",
        title: "Batch time limit (minutes)",
      }),
      30
    ),
    waitSeconds: withDefault(
      Schema.Finite.check(
        Schema.isBetween({ maximum: 3600, minimum: 0 })
      ).annotate({
        description:
          "How long a call waits before answering status working, when the caller does not say. Keep it under callers' call timeout (30 seconds by default in iii).",
        title: "Wait before working (seconds)",
      }),
      20
    ),
  }),
});

export type NarrationSettings = typeof settings.schema.Type;
