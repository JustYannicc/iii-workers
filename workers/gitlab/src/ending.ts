// How a change ended, told apart by when GitLab failed: before anything was sent, nothing happened for
// certain; after it, nobody knows. A caller that takes the second for the first sends it twice.
import {
  AnswerTooLarge,
  ServiceRefused,
  ServiceUnavailable,
  UnexpectedAnswer,
  wasNotSent,
} from "connect/service";
import { Effect } from "effect";

import { NotDone } from "./contracts.ts";
import { isUnclear } from "./posted.ts";
import { reworded } from "./requests.ts";

const sentence = (words: string) => `${words.replace(/\.$/u, "")}.`;

/** GitLab away for a look. One sent on to somewhere else is a refusal, which says where to. */
const isAway = (
  failure: unknown
): failure is ServiceRefused | ServiceUnavailable =>
  failure instanceof ServiceUnavailable ||
  (failure instanceof ServiceRefused && failure.status >= 500);

/** What is read before a change, and the wait for its turn: when GitLab is away then, nothing was sent. */
export const beforehand = <A, E, R>(look: Effect.Effect<A, E, R>) =>
  look.pipe(
    Effect.mapError((failure) =>
      isAway(failure)
        ? new NotDone({
            code: "offline",
            reason: `nothing was sent. ${sentence(failure.reason)}`,
          })
        : failure
    )
  );

/** What GitLab answers a write that asks for what is so already, such as a star on a starred project. */
export const ALREADY_SO = 304;

/** Connect's phrase for an answer that took too long, wherever in what it said that stands. */
const TIMED_OUT = '"said.kind.timeout"';
const isTimeout = ({ said }: ServiceUnavailable) =>
  said !== undefined && JSON.stringify(said).includes(TIMED_OUT);

const LOOK = "It may have happened: look before sending it again.";

const openEnd = (code: "timeout" | "unavailable", reason: string) =>
  new NotDone({ code, reason: `${sentence(reason)} ${LOOK}` });

/**
 * One request that changes something: a refusal stays one, one that certainly was not sent says that, and
 * any other failure leaves open what became of it.
 */
export const sent = <A, E, R>(act: Effect.Effect<A, E, R>) =>
  act.pipe(
    Effect.mapError((failure) => {
      if (failure instanceof ServiceUnavailable) {
        if (wasNotSent(failure)) {
          return new NotDone({
            code: "offline",
            reason: sentence(failure.reason),
          });
        }
        return openEnd(
          isTimeout(failure) ? "timeout" : "unavailable",
          failure.reason
        );
      }
      if (failure instanceof ServiceRefused && failure.status === ALREADY_SO) {
        return reworded(
          failure,
          "GitLab says that it was so already, and changed nothing."
        );
      }
      // A redirect says as little of a change as an error of GitLab's own.
      if (isUnclear(failure) || failure instanceof UnexpectedAnswer) {
        return openEnd("unavailable", failure.reason);
      }
      return failure instanceof AnswerTooLarge
        ? openEnd("unavailable", "GitLab's answer was too large to read")
        : failure;
    })
  );

/** Whether nobody knows how it ended, for a failure `sent` handed on. */
export const isOpenEnd = (failure: unknown): failure is NotDone =>
  failure instanceof NotDone &&
  (failure.code === "timeout" || failure.code === "unavailable");

/** The same open end, with what a look a moment later found. */
export const alsoFound = ({ code, reason }: NotDone, found: string) =>
  new NotDone({ code, reason: `${reason} ${found}` });

const NOT_THERE = 404;
/** What was to be changed is not there any more. */
export const isGone = (failure: unknown): failure is ServiceRefused =>
  failure instanceof ServiceRefused && failure.status === NOT_THERE;

const asKept = (text: string | null | undefined) =>
  (text ?? "").replaceAll("\r\n", "\n");
/** Whether two texts are the same as GitLab keeps them. */
export const isSameText = (
  one: string | null | undefined,
  other: string | null | undefined
) => asKept(one) === asKept(other);

export const changedMeanwhile = (what: string) =>
  new NotDone({
    code: "changed",
    reason: `${what} says something else by now than was, and nothing was changed. Read it again.`,
  });

/** The text that is replaced still says what was read, when the call says what that is. */
export const saysStill = (
  what: string,
  now: string | null | undefined,
  was: string | undefined
) =>
  was === undefined || isSameText(now, was)
    ? Effect.void
    : Effect.fail(changedMeanwhile(what));
