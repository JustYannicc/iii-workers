// What the front door's own answers through iii's voice worker share: the caller's key is checked by
// the proxy first, a caller that hangs up ends the wait, and the turn is recorded without its text.
import type { IncomingMessage, ServerResponse } from "node:http";

import { Effect } from "effect";

import { matchCap } from "./cap-keys.ts";
import type { KeyCap } from "./cap-settings.ts";
import { refuse } from "./cleanup-answer.ts";
import type { Refusal } from "./cleanup-request.ts";
import { present } from "./fields.ts";
import { checkKey, clientKeyOf, keyGuard } from "./limits-keys.ts";
import type { KeyLimits } from "./limits-keys.ts";
import { wasInterrupted } from "./personal-drain.ts";
import { callerOf, pathOf } from "./relay-headers.ts";
import type { Target } from "./relay.ts";
import type { TurnFacts } from "./turn-contract.ts";

export const RETRY_SECONDS = 10;

const NO_KEY: Refusal = {
  code: "missing_client_key",
  message: "A client key is required (Authorization: Bearer … or x-api-key).",
  status: 401,
};
const REFUSED_KEY: Refusal = {
  code: "invalid_client_key",
  message: "The proxy refused this key.",
  status: 401,
};
const UNCHECKED: Refusal = {
  code: "key_unchecked",
  message: "The proxy did not answer for this key.",
  retryAfter: RETRY_SECONDS,
  status: 503,
};

/** Why a request's key may not use a door, if it may not; `tooMany` says what a minute had enough of. */
export const keyRefusals = (limits: KeyLimits, tooMany: string) => {
  const guard = keyGuard(limits);
  return (
    req: IncomingMessage,
    target: Target
  ): Effect.Effect<Refusal | undefined> =>
    Effect.gen(function* checkClientKey() {
      const key = clientKeyOf(req);
      if (key === undefined) {
        return NO_KEY;
      }
      const admission = guard.admit(key.digest, Date.now());
      if (admission === "refused") {
        return REFUSED_KEY;
      }
      if (admission !== "check") {
        return {
          code: "rate_limited",
          message: tooMany,
          retryAfter: admission.wait,
          status: 429,
        };
      }
      const check = yield* checkKey(target, key, req.headers["user-agent"]);
      if (check === "refused") {
        guard.refuse(key.digest, Date.now());
        return REFUSED_KEY;
      }
      return check === "unavailable" ? UNCHECKED : undefined;
    });
};

/** Whether the request's key has a token or cost limit, which Voice's answers cannot be counted by. */
export const isCountedByUse = (
  req: IncomingMessage,
  caps: ReadonlyMap<string, KeyCap>
) => {
  const cap = matchCap(req, caps);
  return (
    cap !== undefined &&
    cap !== "invalid" &&
    (cap.tokens !== undefined || cap.costUsd !== undefined)
  );
};

export type Answer<A> =
  | { readonly answered: A }
  | { readonly refused: Refusal };

/** One request the door answers itself, from its answer to the facts its turn is recorded with. */
export const answerTurn = <A, R>(
  req: IncomingMessage,
  res: ServerResponse,
  target: Target,
  own: {
    readonly answer: Effect.Effect<Answer<A>, never, R>;
    /** What the caller hears when something breaks that nobody thought of. */
    readonly broken: Refusal;
    readonly facts: (answered: A | undefined) => Partial<TurnFacts>;
    readonly send: (answered: A) => void;
  }
) =>
  Effect.gen(function* answerOwnTurn() {
    const started = performance.now();
    const closed = Effect.callback<undefined>((resume) => {
      const close = () => {
        resume(Effect.undefined);
      };
      if (res.closed) {
        close();
      } else {
        res.once("close", close);
      }
    });
    // A caller that hangs up ends the wait for Voice.
    const answer: Answer<A> | undefined = yield* Effect.raceFirst(
      own.answer.pipe(
        // Whatever breaks, the caller gets an answer and a capped key its slot back.
        Effect.catchDefect(() =>
          Effect.logError("An answer through Voice broke.", {
            path: pathOf(req.url),
          }).pipe(Effect.as({ refused: own.broken }))
        )
      ),
      closed
    );
    if (answer !== undefined) {
      if ("refused" in answer) {
        refuse(res, answer.refused);
      } else {
        own.send(answer.answered);
      }
      yield* closed;
    }
    const cut = wasInterrupted(req.socket) ? "interrupted" : "client-gone";
    const sent = res.statusCode < 500 ? "completed" : "upstream-failed";
    return {
      ...callerOf(req),
      durationMs: Math.round(performance.now() - started),
      instance: target.instance,
      method: "POST",
      outcome: res.writableFinished ? sent : cut,
      path: pathOf(req.url),
      streamed: false,
      transport: "http",
      upstreamSent: false,
      websocket: false,
      ...own.facts(
        answer === undefined || "refused" in answer
          ? undefined
          : answer.answered
      ),
      ...present({ status: res.headersSent ? res.statusCode : undefined }),
    } satisfies TurnFacts;
  });
