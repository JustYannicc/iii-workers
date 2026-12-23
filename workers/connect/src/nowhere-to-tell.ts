// How notify says that a message surely went to nobody, so it is still to be told. Their reasons
// are in other workers' words, so they are not read. Any other failure may have come after the
// message did.
import { Schema } from "effect";

/** There is no chat of the person's own to write to (notify/contracts). */
export class NowhereToTell extends Schema.TaggedError<NowhereToTell>()(
  "NowhereToTell",
  {}
) {}

/** Or the network it is on is not running, or it was written to too often (messages/contracts). */
export const NotTold = Schema.Union([
  NowhereToTell,
  Schema.TaggedStruct("NoSuchBackend", {}),
  Schema.TaggedStruct("TooFast", {}),
]);
