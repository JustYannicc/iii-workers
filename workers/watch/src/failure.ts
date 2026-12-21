import * as Schema from "effect/Schema";

// Only the operation's public message crosses a monitoring boundary.
export class WatchUnavailable extends Schema.TaggedError<WatchUnavailable>()(
  "WatchUnavailable",
  { message: Schema.String }
) {}

export const invalidCapture = () =>
  new WatchUnavailable({ message: "invalid_watch_capture" });
export const isInvalidCapture = Schema.is(
  Schema.Struct({
    _tag: Schema.Literal("WatchUnavailable"),
    message: Schema.Literal("invalid_watch_capture"),
  })
);
