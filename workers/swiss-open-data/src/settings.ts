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
          "How much memory answers kept for reuse may take. The least recently used go first.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(64))),
    client_name: Schema.NonEmptyString.annotate({
      description:
        "The name the public services see in the User-Agent: what this software is.",
    }).pipe(
      Schema.withDecodingDefaultKey(Effect.succeed("iii-swiss-open-data/0.1"))
    ),
    contact: Schema.String.annotate({
      description:
        "How a public service's operator can reach whoever runs this worker, such as an email address or a web page, added to the User-Agent. Empty sends none.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
    language: Language.annotate({
      description:
        "The language of names, titles and descriptions where a source has several: de, fr, it or en. A call's own language wins.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed("en" as const))),
    most_download_megabytes: count(1, 64)
      .annotate({
        description:
          "The largest file swiss-open-data::datasets::fetch downloads. Larger files fail with TooLarge and their size.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(20))),
    most_rows: count(1, 5000)
      .annotate({
        description:
          "The most rows swiss-open-data::datasets::fetch returns in one call, whatever the call asks for. Page with offset.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(500))),
    watch_disruptions_minutes: count(0, 1440)
      .annotate({
        description:
          "How often SBB's disruptions are checked for swiss-open-data::on-disruption, in minutes. 0 stops watching. A check is one small request.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(5))),
    watch_warnings_minutes: count(0, 1440)
      .annotate({
        description:
          "How often MeteoSwiss's warnings are checked for swiss-open-data::on-warning, in minutes. 0 stops watching. A check downloads the whole Swiss feed, about 9 MB, so it is off unless set.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(0))),
    requests_per_host: count(1, 16)
      .annotate({
        description:
          "How many requests may be open to one public service at once. The rest wait their turn.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(4))),
  }),
});
