import { Schema } from "effect";

/**
 * notify has no chat of the person's own to write to: nothing was sent (notify/contracts). Its
 * reason is in notify's words, so it is not read.
 */
export class NowhereToTell extends Schema.TaggedError<NowhereToTell>()(
  "NowhereToTell",
  {}
) {}
