/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What a person can change in iii while the worker runs: the language answers come in, how the
// worker introduces itself to the public services it reads, and how hard it may lean on them.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

export const Language = Schema.Literals(["de", "fr", "it", "en"]);
export type Language = typeof Language.Type;

const count = (minimum: number, maximum: number) =>
  Schema.Int.check(Schema.isBetween({ maximum, minimum }));

export const settings = defineSettings({
  description:
    "The language swiss-open-data answers in, the name it gives the public services it reads, and how much it asks of them.",
  schema: Schema.Struct({
    cache_megabytes: count(1, 512)
      .annotate({
        description:
          "How much memory recent answers may take, so a repeated question is answered without asking the service again.",
        title: "Memory for recent answers (MiB)",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(64))),
    client_name: Schema.NonEmptyString.annotate({
      description:
        "The name public services see for this software when it asks them for data.",
      title: "Name shown to public services",
    }).pipe(
      Schema.withDecodingDefaultKey(Effect.succeed("iii-swiss-open-data/0.1"))
    ),
    contact: Schema.String.annotate({
      description:
        "The email address or web page where public services can reach you, sent to them with every request, or empty to send none.",
      title: "Contact for service operators",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
    language: Language.annotate({
      description:
        "The language of names and texts when a call does not say: de for German, fr for French, it for Italian or en for English.",
      title: "Language",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed("en" as const))),
    most_download_megabytes: count(1, 64)
      .annotate({
        description:
          "Refuse dataset files larger than this, or than the web worker's own limit when that is lower.",
        title: "Largest download (MiB)",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(20))),
    most_rows: count(1, 5000)
      .annotate({
        description:
          "How many rows of a dataset one answer can hold, even when a call asks for more.",
        title: "Most rows per answer",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(500))),
    watch_disruptions_minutes: count(0, 1440)
      .annotate({
        description:
          "How often to check SBB for disruptions while something listens for them, with 0 stopping the checks.",
        title: "Disruption check interval (minutes)",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(5))),
    watch_warnings_minutes: count(0, 1440)
      .annotate({
        description:
          "How often to check MeteoSwiss for weather warnings while something listens for them, downloading about 9 MB each time and twice that on stormy days, with 0 stopping the checks.",
        title: "Weather warning check interval (minutes)",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(30))),
    requests_per_host: count(1, 16)
      .annotate({
        description:
          "How many requests are open to one public service at the same time, with the rest waiting their turn.",
        title: "Requests per service at once",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(4))),
  }),
});
