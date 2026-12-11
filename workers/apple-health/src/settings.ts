// What a person can change in iii while the worker runs, with `configuration::set`. An import
// reads them once, when it starts.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

export const settings = defineSettings({
  description: "How apple-health imports an Apple Health export.",
  schema: Schema.Struct({
    batch_size: Schema.Int.check(
      Schema.isBetween({ maximum: 5000, minimum: 1 })
    )
      .annotate({
        description: "Records handed to health::ingest per call, 5000 at most.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(2000))),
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
        "The person's usual IANA time zone, such as Europe/Zurich, for records without their own HKTimeZone. Empty: the offset written in the export, which is the phone's at export time.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
  }),
});
