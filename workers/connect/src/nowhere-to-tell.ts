// How notify says that a message surely went to nobody, so it is still to be told. Their reasons
// are in other workers' words, so they are not read. Any other failure may have come after the
// message did.
import { Schema } from "effect";
import { CallFailed, neverLanded } from "iii-effect";

/**
 * There is no chat of the person's own to write to, or, when it is passing, the engine did not tell
 * notify who called (notify/contracts).
 */
export class NowhereToTell extends Schema.TaggedError<NowhereToTell>()(
  "NowhereToTell",
  { passing: Schema.optionalKey(Schema.Boolean) }
) {}

/**
 * notify has the notice and looks after it: it still tries, or tried for a day and shows in iii that
 * it did not reach the person's device.
 */
const WithNotify = Schema.Union([
  Schema.TaggedStruct("DeliveryPending", {}),
  Schema.TaggedStruct("DeliveryExpired", {}),
]);

/** notify sent it and cannot say whether it arrived. */
const Unsure = Schema.TaggedStruct("DeliveryUnknown", {});

/** notify could not read or write its records. Under the same id it never sends one twice. */
const Unwritten = Schema.TaggedStruct("OutboxUnavailable", {});

/** notify does not take it from whoever it says called, or not with this link (notify/contracts). */
const Refused = Schema.TaggedStruct("NotificationLinkRefused", {});

/**
 * Or the network it is on is not running, it was written to too often, or its id is none
 * (messages/contracts).
 */
export const NotTold = Schema.Union([
  WithNotify,
  Unsure,
  Unwritten,
  Refused,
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
 * Whether the same notice may go again at once: it surely reached nobody, or notify knows by its id
 * whether it did. A failed call from further in, which notify passes on,
 * may have come after it was sent, whatever its code.
 */
export const mayGoAgain = (failure: typeof NotTold.Type): boolean =>
  failure instanceof CallFailed
    ? DOORS.has(failure.functionId) && neverLanded(failure)
    : !Schema.is(Schema.Union([WithNotify, Unsure]))(failure);

export const isUnsure = Schema.is(Unsure);

/** Whether notify has it now, so nobody needs to hand it over again. */
export const isWithNotify = Schema.is(WithNotify);

/** Whether the same would come of it at the next look: no chat to write to, a wrong one, or refused. */
export const nobodyToTell = (failure: typeof NotTold.Type): boolean =>
  (failure instanceof NowhereToTell && failure.passing !== true) ||
  failure._tag === "BadId" ||
  failure._tag === "NotificationLinkRefused" ||
  failure._tag === "NoSuchBackend";
