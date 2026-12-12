/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// A Google Health data point as the worker answers it, and the page token, shared by the reads in
// contracts.ts and the opt-in reads in extras.contracts.ts.
import { Schema } from "effect";
import { LocalDate } from "health/contracts";

const Text = Schema.NullOr(Schema.String);

/** Where a point came from, as Google Health records it. */
export const PointOrigin = Schema.Struct({
  app: Text.annotate({
    description:
      "The app that wrote it: an Android package or an iOS bundle id.",
  }),
  device: Text.annotate({
    description: "The device's name, such as Fitbit Air.",
  }),
  platform: Text.annotate({
    description:
      "What uploaded it: FITBIT, HEALTH_CONNECT, HEALTH_KIT (copied in from Apple Health by the Google Health iOS app), FIT, GOOGLE_WEB_API and others.",
  }),
  recording_method: Text.annotate({
    description:
      "MANUAL, PASSIVELY_MEASURED, ACTIVELY_MEASURED, DERIVED or UNKNOWN.",
  }),
});

export const DataPoint = Schema.Struct({
  day: Schema.NullOr(LocalDate).annotate({
    description:
      "The person's own day it belongs to: a night's end, a session's start.",
  }),
  id: Text.annotate({
    description:
      "Google's id for the point, where the type has them (sleep, exercise); null for most.",
  }),
  origin: Schema.NullOr(PointOrigin).annotate({
    description: "Null for reconciled points, which merge sources.",
  }),
  values: Schema.Record(Schema.String, Schema.Unknown).annotate({
    description:
      "The point's own fields as Google writes them, camelCase, int64 values as strings: steps' count and interval, weight's weightGrams and sampleTime.",
  }),
});
export type DataPoint = typeof DataPoint.Type;

export const Next = Schema.NullOr(Schema.String).annotate({
  description: "Pass as page_token for the next page; null on the last.",
});
