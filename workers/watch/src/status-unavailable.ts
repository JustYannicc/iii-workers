import * as Schema from "effect/Schema";

// A literal keeps the typed failure intact without a failure-detail read.
export class StatusUnavailable extends Schema.TaggedError<StatusUnavailable>()(
  "WatchUnavailable",
  { message: Schema.Literal("Provider status unavailable") }
) {}
