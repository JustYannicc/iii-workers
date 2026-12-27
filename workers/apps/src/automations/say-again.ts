// When a word to the person that failed may be tried again without telling them twice.
import { CallFailed, neverLanded } from "iii-effect";
import type { Failure as NotTold } from "notify/contracts";

/** The two calls a word goes through before anything is sent. */
const DOORS = ["messages::notes::send", "notify::send"] as const;

/** Whether notify or messages itself never took the word. */
export const neverTaken = (failure: { readonly _tag: string }): boolean =>
  DOORS.some((door) => neverLanded(failure, door));

const LOST: ReadonlySet<string> = new Set([
  "TIMEOUT",
  "interrupted",
  "invocation_stopped",
]);

/** Whether one of the two took the word, or may have, and its answer never came: slow, or stopped. */
export const isAnswerLost = (failure: { readonly _tag: string }): boolean =>
  failure instanceof CallFailed &&
  LOST.has(failure.code) &&
  DOORS.some((door) => door === failure.functionId);

/**
 * Whether surely nothing was sent and a moment later it may be: notify or messages is away, the chat
 * was written to too often, or notify was not told who calls.
 * A worker missing further in, which notify passes on, may be missed after the message went out.
 */
export const isToSayAgain = (failure: typeof NotTold.Type): boolean =>
  neverTaken(failure) ||
  failure._tag === "NotificationLinkRefused" ||
  failure._tag === "TooFast" ||
  (failure._tag === "NowhereToTell" && failure.passing === true);
