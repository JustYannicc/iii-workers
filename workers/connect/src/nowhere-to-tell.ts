// How notify says that a message surely went to nobody, so it is still to be told. Their reasons
// are in other workers' words, so they are not read. Any other failure may have come after the
// message did.
import { Schema } from "effect";
import { CallFailed, neverLanded } from "iii-effect";

/** There is no chat of the person's own to write to (notify/contracts). */
export class NowhereToTell extends Schema.TaggedError<NowhereToTell>()(
  "NowhereToTell",
  {}
) {}

/**
 * Or the network it is on is not running, it was written to too often, or its id is none
 * (messages/contracts).
 */
export const NotTold = Schema.Union([
  NowhereToTell,
  CallFailed,
  Schema.TaggedStruct("BadId", {}),
  Schema.TaggedStruct("NoSuchBackend", {}),
  Schema.TaggedStruct("TooFast", {}),
]);

/** The two calls a message goes through before anything is sent. */
const DOORS: ReadonlySet<string> = new Set([
  "messages::notes::send",
  "notify::send",
]);

/**
 * Whether the message surely reached nobody. A failed call from further in, which notify passes on,
 * may have come after it was sent, whatever its code.
 */
export const surelyNotTold = (failure: typeof NotTold.Type): boolean =>
  failure instanceof CallFailed
    ? DOORS.has(failure.functionId) && neverLanded(failure)
    : true;
