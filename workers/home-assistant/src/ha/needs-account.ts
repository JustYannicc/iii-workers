import { Schema } from "effect";

/** No Home Assistant account is connected because Connect cannot carry its WebSocket. */
export class NeedsAccount extends Schema.TaggedError<NeedsAccount>()(
  "NeedsAccount",
  { reason: Schema.String }
) {}
