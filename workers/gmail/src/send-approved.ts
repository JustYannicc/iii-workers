// The one door through which a draft goes out. It holds the draft to what the person approved and
// asks to send it only then, with no other call of this worker in between; how it is sent is an
// argument, so that every way there is runs behind the same check. One call sends one way: after an
// answer that leaves open whether the mail went out, no other way is tried, since that could send it
// twice.
import {
  given,
  ServiceRefused,
  ServiceUnavailable,
  UnexpectedAnswer,
  wasNotAsked,
  withoutAdvice,
} from "connect/service";
import type { ServiceCall } from "connect/service";
import type { toolFailures } from "connect/tool-contract";
import { Clock, Effect, Result, Semaphore } from "effect";
import { EvlogLogger, withoutCallsAgain } from "iii-effect";

import { DraftNotFound } from "./compose-contracts.ts";
import { ME, Message } from "./google.ts";
import { mayHaveChanged } from "./outcomes.ts";
import type { Approved } from "./sendable-now.ts";
import { isStill } from "./sendable-now.ts";
import { service } from "./service.ts";
import { onceKnown } from "./whose.ts";

type Failure =
  | (typeof service.Failure)["Type"]
  | InstanceType<(typeof toolFailures)[number]>;

export interface DraftOf {
  readonly account: string | undefined;
  readonly id: string;
}

/** What came of asking to send. Every way has to tell these four apart. */
export type SendResult =
  | {
      readonly message: {
        readonly id: string;
        readonly label_ids: readonly string[];
        readonly thread_id: string;
      };
      readonly result: "sent";
    }
  /** The draft was not there any more: sent or deleted before. */
  | { readonly result: "draft_gone" }
  /** Nobody knows: an error of the service's own, a redirect, or its answer was lost. */
  | { readonly result: "may_have_gone_out"; readonly why: Failure }
  /** Refused for certain. */
  | { readonly result: "not_sent"; readonly why: Failure };

const LOOK_FIRST =
  "The mail may have gone out: look for it under Sent in Gmail before sending it again.";
/** Before what a failure with `may_have_run` says itself: to look before trying again. */
const WHERE = "A mail that went out is under Sent in Gmail.";

/**
 * Why nobody knows whether a mail went out, with what to do before it is sent again: said once, and
 * as exactly as Gmail allows, in place of connect's own advice.
 */
export const lookFirst = (why: Failure): Failure => {
  if (
    why._tag !== "ServiceRefused" &&
    why._tag !== "ServiceUnavailable" &&
    why._tag !== "UnexpectedAnswer"
  ) {
    return why;
  }
  const { service: name } = why;
  const isSaidBeside = "may_have_run" in why && why.may_have_run;
  const reason = `${withoutAdvice(why).replace(/\.$/u, "")}. ${isSaidBeside ? WHERE : LOOK_FIRST}`;
  if (why._tag === "ServiceUnavailable") {
    return new ServiceUnavailable({
      ...given({ may_have_run: why.may_have_run }),
      reason,
      service: name,
    });
  }
  if (why._tag === "UnexpectedAnswer") {
    return new UnexpectedAnswer({ reason, service: name });
  }
  const { code, may_have_run, redirected_to, retry_after, status } = why;
  return new ServiceRefused({
    ...given({ code, may_have_run, redirected_to, retry_after }),
    // Its own words go on after the reason then, and bring the full stop.
    reason: may_have_run === true ? reason.replace(/\.$/u, "") : reason,
    service: name,
    status,
  });
};

/**
 * Looks whether a draft is, right now, what was approved, and fails when it is not or nobody can
 * tell. Gmail's own is isStill; a way that may not ask the API brings one that does not, and says
 * itself, as DraftNotFound, when the draft is gone.
 */
export type Look<E, R> = (
  draft: DraftOf,
  approved: Approved
) => Effect.Effect<void, E, R>;

/** A way to send a draft. It is only ever run by sendApproved. */
export type Way<R> = (draft: DraftOf) => Effect.Effect<SendResult, never, R>;

/** Gmail's 404 for a draft is the draft being gone; every other refusal stays what it is. */
export const gone =
  (id: string) =>
  <E>(error: E): E | DraftNotFound =>
    error instanceof ServiceRefused && error.status === 404
      ? new DraftNotFound({ id })
      : error;

/**
 * Held from the look at a draft to its send, and while one is replaced, so that no other call of
 * this worker changes a draft in between.
 */
const oneAtATime = Semaphore.makeUnsafe(1);
export const alone = <A, E, R>(change: Effect.Effect<A, E, R>) =>
  oneAtATime.withPermits(1)(change);

/** What came of a request that sends a mail: a refusal for certain is a 4xx, or never having asked. */
export const answerOf = (request: ServiceCall) =>
  service.send(request).pipe(
    service.as(Message),
    Effect.match({
      onFailure: (why) => ({
        result: mayHaveChanged(why)
          ? ("may_have_gone_out" as const)
          : ("not_sent" as const),
        why,
      }),
      onSuccess: (message) => ({
        message: {
          id: message.id,
          label_ids: message.labelIds ?? [],
          thread_id: message.threadId,
        },
        result: "sent" as const,
      }),
    })
  );

/** By Gmail itself: https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.drafts/send */
const byGmail = ({ account, id }: DraftOf) =>
  answerOf({
    account,
    body: { id },
    method: "POST",
    path: `${ME}/drafts/send`,
  }).pipe(
    Effect.map((answer): SendResult =>
      answer.result !== "sent" &&
      answer.why._tag === "ServiceRefused" &&
      answer.why.status === 404
        ? { result: "draft_gone" }
        : answer
    )
  );

/**
 * Sends a draft, once it is, right now, what the person approved. It fails when it is not, or when
 * that could not be looked up, and nothing was sent then; what came of the sending is its answer.
 * `justBefore` runs between the check and the sending, and stops it by failing. A draft the person
 * edits in Gmail in the moment between the look and the send goes out changed: Gmail takes no
 * condition with a send. So a send that never started is not made again here: whoever does it runs
 * the whole of this again, the look first.
 */
export const sendApproved = <
  E = never,
  R = never,
  W = never,
  LE = never,
  LR = never,
>({
  account,
  approved,
  id,
  justBefore = Effect.void,
  look,
  way,
}: DraftOf & {
  readonly approved: Approved;
  readonly justBefore?: Effect.Effect<void, E, R>;
  /** isStill unless given. */
  readonly look?: Look<LE, LR>;
  /** Gmail's own drafts.send unless given. */
  readonly way?: Way<W>;
}) =>
  Effect.gen(function* send() {
    const looking: Effect.Effect<
      void,
      DraftNotFound | LE | Effect.Error<ReturnType<typeof isStill>>,
      LR | Effect.Services<ReturnType<typeof isStill>>
    > =
      look === undefined
        ? isStill(account, id, approved).pipe(Effect.mapError(gone(id)))
        : look({ account, id }, approved);
    yield* looking.pipe(onceKnown);
    yield* justBefore;
    const sending: Effect.Effect<
      SendResult,
      never,
      W | Effect.Services<ReturnType<typeof byGmail>>
    > = way === undefined ? byGmail({ account, id }) : way({ account, id });
    const answer = yield* sending.pipe(
      onceKnown,
      Effect.catch((error) =>
        Effect.succeed<SendResult>({ result: "not_sent", why: error })
      )
    );
    const log = yield* EvlogLogger;
    log.set({
      gmail: {
        draft_id: id,
        send: answer.result,
        ...(answer.result === "sent" && { message_id: answer.message.id }),
      },
    });
    return answer;
  }).pipe(alone);

/** How often a send connect never took is tried in all, and after how long no new try begins. */
const MOST_TRIES = 3;
const NO_NEW_TRY_AFTER_MS = 10_000;

/**
 * Runs `send`, what is read before a mail goes out and the sending, again from its start while connect
 * certainly took none of it. `call` would make such a read again by itself, inside a try and past its
 * count: that is off here. No new try begins ten seconds after the first, since each may wait eight for
 * connect to be told who calls, and whoever called waits thirty; the time the approval took is not in
 * it. For a send on a person's approval, which is used up by then; a scheduled one has waits of its own.
 */
export const untilTaken = Effect.fnUntraced(function* untilTaken<
  A extends SendResult,
  E extends { readonly _tag: string },
  R,
>(send: Effect.Effect<A, E, R>) {
  const begun = yield* Clock.currentTimeMillis;
  for (let tries = 1; ; tries += 1) {
    const tried = yield* Effect.result(withoutCallsAgain(send));
    const isUntaken = Result.isFailure(tried)
      ? wasNotAsked(tried.failure)
      : tried.success.result === "not_sent" && wasNotAsked(tried.success.why);
    const passed = (yield* Clock.currentTimeMillis) - begun;
    if (!isUntaken || tries === MOST_TRIES || passed > NO_NEW_TRY_AFTER_MS) {
      return yield* Effect.fromResult(tried);
    }
  }
});
