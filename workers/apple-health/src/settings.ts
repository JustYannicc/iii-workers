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
          "Records handed to health::ingest per call at most, 2 to 5000; no more than this ever wait to be handed in.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(2000))),
    max_xml_mib: Schema.Int.check(
      Schema.isBetween({ maximum: 1_048_576, minimum: 1 })
    )
      .annotate({
        description:
          "The most XML an import reads, in MiB, inflated from the zip or not, before it stops with inflated_too_large. 10240 (10 GiB) by default: twice the largest exports people report (a decade of Watch data is a few GB), while a zip bomb, which inflates up to a thousand times its size, stops there instead of keeping the worker busy for hours.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(10_240))),
    max_records: Schema.Int.check(
      Schema.isBetween({ maximum: 1_000_000_000, minimum: 1 })
    )
      .annotate({
        description:
          "The most top-level records (Record, Workout, ActivitySummary) an import reads before it stops with too_many_records. 20 million by default: real exports hold 4 to 10 million.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(20_000_000))),
    read_seconds: Schema.Int.check(
      Schema.isBetween({ maximum: 86_400, minimum: 1 })
    )
      .annotate({
        description:
          "The longest one read of export.xml (Me, audiograms, vision prescriptions, HRV beats, workout events, metadata, other records) may take, in seconds, before it stops and fails: every page is read from the export's start. 900 (15 minutes) by default.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(900))),
    read_max_mib: Schema.Int.check(
      Schema.isBetween({ maximum: 1_048_576, minimum: 1 })
    )
      .annotate({
        description:
          "The most XML one read of export.xml (Me, audiograms, vision prescriptions, HRV beats, workout events, metadata, other records) reads, in MiB, before it fails: every page is read from the export's start, while every other read waits. 2048 (2 GiB) by default; audiograms and vision prescriptions are near the export's end, so reading them from a larger export needs this raised.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(2048))),
    skip_types: Schema.Array(Schema.String)
      .annotate({
        description:
          "Apple types not to import, such as HKQuantityTypeIdentifierHeartRate; counted as skipped.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
    sleep_gap_minutes: Schema.Int.check(
      Schema.isBetween({ maximum: 1440, minimum: 1 })
    )
      .annotate({
        description:
          "Sleep spans of one source closer than this are one night.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(120))),
    time_zone: Schema.String.annotate({
      description:
        "The person's usual IANA time zone, such as America/Chicago, for records without their own HKTimeZone. Empty: the offset written in the export, which is the phone's at export time.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
  }),
});
