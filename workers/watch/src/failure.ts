import * as Schema from "effect/Schema";

// Only the operation's public message crosses a monitoring boundary.
export class WatchUnavailable extends Schema.TaggedError<WatchUnavailable>()(
  "WatchUnavailable",
  { message: Schema.String }
) {}
