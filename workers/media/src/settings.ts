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
        title: "Storage bucket",
        description:
          "The storage bucket downloads go into, which must already exist.",
      }),
      "media"
    ),
    fileBuckets: withDefault(
      Schema.Array(Schema.String).annotate({
        title: "Buckets transcripts may read from",
        description:
          "The storage buckets that files to transcribe may come from, with files in any other bucket refused.",
      }),
      ["media"]
    ),
    cpus: withDefault(
      Schema.Int.check(Schema.isBetween({ maximum: 64, minimum: 1 })).annotate({
        title: "Processor cores per job",
        description:
          "How many processor cores one job may use, with more making transcripts faster.",
      }),
      8
    ),
    fineModelMinutes: withDefault(
      positive.annotate({
        title: "Longest audio for the better model (minutes)",
        description:
          "How long audio can be and still be transcribed by the more accurate, slower speech model, with longer audio using the faster one.",
      }),
      30
    ),
    keepFileHours: withDefault(
      count.annotate({
        title: "Downloads kept for (hours)",
        description:
          "How long a download stays in storage before it is deleted, with 0 deleting it at the next hourly cleanup.",
      }),
      24
    ),
    keepTextHours: withDefault(
      count.annotate({
        title: "Transcripts and captions kept for (hours)",
        description:
          "How long transcripts, captions and details of a link are kept before they are read again, with 0 keeping none.",
      }),
      8760
    ),
    maxAudioMinutes: withDefault(
      positive.annotate({
        title: "Longest audio to transcribe (minutes)",
        description:
          "Refuse to transcribe audio longer than this when there are no captions to use instead.",
      }),
      120
    ),
    maxDownloadMb: withDefault(
      positive.annotate({
        title: "Largest file (MiB)",
        description:
          "Refuse downloads and stored files larger than this, unless the site offers a smaller version.",
      }),
      4096
    ),
    memoryGb: withDefault(
      positive.annotate({
        title: "Memory per job (GiB)",
        description:
          "How much memory one job may use, with a job that needs more failing.",
      }),
      4
    ),
    speech: withDefault(
      Schema.Boolean.annotate({
        title: "Transcribe audio without captions",
        description:
          "Turn audio without captions into text with a speech model on the worker's own computer, or refuse it when this is off.",
      }),
      true
    ),
    timeoutMinutes: withDefault(
      Schema.Finite.check(
        Schema.isBetween({ maximum: 120, minimum: 1 })
      ).annotate({
        title: "Job time limit (minutes)",
        description:
          "How long one job may take, including its wait for a free place, before it is stopped.",
      }),
      25
    ),
    waitSeconds: withDefault(
      Schema.Finite.check(
        Schema.isBetween({ maximum: 3600, minimum: 0 })
      ).annotate({
        title: "Longest wait for a result (seconds)",
        description:
          "How long a call waits for a transcript, download or other result before answering that it is still being worked on.",
      }),
      20
    ),
  }),
});

export type MediaSettings = typeof settings.schema.Type;
/** The service `settings.get` needs: the worker's current settings. */
export type CurrentSettings = Effect.Services<typeof settings.get>;
