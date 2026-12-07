// What a person can change in iii while the worker runs. The console builds a form from this
// schema; every field has a default and a description. What belongs to the machine the worker
// runs on (its container program, its disk) is not here: see host.ts.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

const withDefault = <S extends Schema.Top>(schema: S, value: S["Encoded"]) =>
  schema.pipe(Schema.withDecodingDefaultKey(Effect.succeed(value)));

const positive = Schema.Finite.check(Schema.isGreaterThan(0));
const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

export const settings = defineSettings({
  // Serving waits for the stored settings: a call in the worker's first moments must not run on
  // defaults a person has overridden, such as putting audio into words when that is switched off.
  wait: "10 seconds",
  description:
    "How the media worker works: how long a call waits, how speech is put into words, the limits of its containers and downloads, and how long results and files are kept.",
  schema: Schema.Struct({
    bucket: withDefault(
      Schema.String.check(
        Schema.isPattern(/^[a-z0-9][a-z0-9_-]{0,62}$/u)
      ).annotate({
        description:
          "The bucket in iii's storage worker that downloads go into. It must exist there.",
      }),
      "media"
    ),
    fileBuckets: withDefault(
      Schema.Array(Schema.String).annotate({
        description:
          "The storage buckets media::transcript may read a file from. A file elsewhere fails with refused.",
      }),
      ["media"]
    ),
    cpus: withDefault(
      Schema.Int.check(Schema.isBetween({ maximum: 64, minimum: 1 })).annotate({
        description: "Processor cores one job's container may use.",
      }),
      8
    ),
    fineModelMinutes: withDefault(
      positive.annotate({
        description:
          "Audio up to this long is put into words by the better, slower speech model; longer audio by the faster one.",
      }),
      30
    ),
    keepFileHours: withDefault(
      count.annotate({
        description:
          "How long a download stays in storage before it is deleted. 0 deletes it at the next sweep (hourly).",
      }),
      24
    ),
    keepTextHours: withDefault(
      count.annotate({
        description:
          "How long details, captions and transcripts are kept, so asking again is free. 0 keeps nothing.",
      }),
      8760
    ),
    maxAudioMinutes: withDefault(
      positive.annotate({
        description:
          "The longest audio put into words. Longer fails with too_large.",
      }),
      120
    ),
    maxDownloadMb: withDefault(
      positive.annotate({
        description: "The largest file media::download fetches, in megabytes.",
      }),
      4096
    ),
    memoryGb: withDefault(
      positive.annotate({ description: "Memory one job's container may use." }),
      4
    ),
    speech: withDefault(
      Schema.Boolean.annotate({
        description:
          "Put audio into words with the local speech model when there are no captions. Off, media::transcript fails with no_captions instead.",
      }),
      true
    ),
    timeoutMinutes: withDefault(
      Schema.Finite.check(
        Schema.isBetween({ maximum: 120, minimum: 1 })
      ).annotate({
        description:
          "The longest one job may take in all, two hours at most. Its container is removed after this.",
      }),
      25
    ),
    waitSeconds: withDefault(
      Schema.Finite.check(
        Schema.isBetween({ maximum: 3600, minimum: 0 })
      ).annotate({
        description:
          "How long a call waits before answering with status working, when the caller does not say. Keep it under the callers' call timeout (30 seconds by default in iii).",
      }),
      20
    ),
  }),
});

export type MediaSettings = typeof settings.schema.Type;
/** The service `settings.get` needs: the worker's current settings. */
export type CurrentSettings = Effect.Services<typeof settings.get>;
