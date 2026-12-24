// What a person can change in iii while the worker runs, with `configuration::set`. An import
// reads them once, when it starts.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

export const settings = defineSettings({
  description: "How apple-health imports an Apple Health export.",
  schema: Schema.Struct({
    batch_size: Schema.Int.check(
      Schema.isBetween({ maximum: 5000, minimum: 2 })
    )
      .annotate({
        description:
          "The largest number of records an import hands to the health worker at once, which also limits how many wait in memory.",
        title: "Records per batch",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(2000))),
    max_xml_mib: Schema.Int.check(
      Schema.isBetween({ maximum: 1_048_576, minimum: 1 })
    )
      .annotate({
        description:
          "Stop an import once it has read more than this much unzipped data, keeping what was already imported.",
        title: "Largest import (MiB)",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(10_240))),
    max_records: Schema.Int.check(
      Schema.isBetween({ maximum: 1_000_000_000, minimum: 1 })
    )
      .annotate({
        description:
          "Stop an import once it has read more than this many records, keeping what was already imported.",
        title: "Most records per import",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(20_000_000))),
    read_seconds: Schema.Int.check(
      Schema.isBetween({ maximum: 86_400, minimum: 1 })
    )
      .annotate({
        description:
          "How long to search an export, such as for hearing tests or workout laps, before giving up.",
        title: "Export search timeout (seconds)",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(900))),
    read_max_mib: Schema.Int.check(
      Schema.isBetween({ maximum: 1_048_576, minimum: 1 })
    )
      .annotate({
        description:
          "How much unzipped data to search in an export, such as for hearing tests, before giving up, so raise it if your export is larger.",
        title: "Export search limit (MiB)",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(2048))),
    skip_types: Schema.Array(Schema.String)
      .annotate({
        description:
          "The data types an import leaves out, by Apple's name such as HKQuantityTypeIdentifierHeartRate, without removing any already imported.",
        title: "Data types to skip",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
    sleep_gap_minutes: Schema.Int.check(
      Schema.isBetween({ maximum: 1440, minimum: 1 })
    )
      .annotate({
        description:
          "How long a break in sleep can be before a new night starts, where importing again after a change can leave some sleep counted twice.",
        title: "Longest break within a night (minutes)",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(120))),
    time_zone: Schema.String.annotate({
      description:
        "The time zone used for imported data that comes without one, such as Europe/Berlin, or empty for your phone's UTC offset at the time of the export.",
      title: "Time zone",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
  }),
});
