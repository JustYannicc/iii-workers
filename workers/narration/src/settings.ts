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
        title: "Storage bucket",
        description:
          "The storage bucket clips go into, which must already exist.",
      }),
      "narration"
    ),
    concurrency: withDefault(
      Schema.Int.check(Schema.isBetween({ maximum: 32, minimum: 1 })).annotate({
        title: "Clips at once",
        description: "How many clips of a batch are rendered at the same time.",
      }),
      4
    ),
    maxClips: withDefault(
      Schema.Int.check(
        Schema.isBetween({ maximum: 5000, minimum: 1 })
      ).annotate({
        title: "Largest batch (clips)",
        description: "Refuse batches with more clips than this.",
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
        title: "Batch time limit (minutes)",
        description:
          "How long a batch may take before it fails and its clips are deleted, although a provider may still charge for the ones already made.",
      }),
      30
    ),
    waitSeconds: withDefault(
      Schema.Finite.check(
        Schema.isBetween({ maximum: 3600, minimum: 0 })
      ).annotate({
        title: "Longest wait for a result (seconds)",
        description:
          "How long a call waits for a batch before answering that it is still being worked on.",
      }),
      20
    ),
  }),
});

export type NarrationSettings = typeof settings.schema.Type;
