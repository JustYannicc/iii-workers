// The requests a sign-in's start makes before its person sees a page: where the service's addresses are,
// and an app of its own where the service takes one. One that got no answer goes once more, since a
// connection that broke is over a moment later and the person is waiting; but a registration only when
// it surely never arrived, or the service would keep a second app. Only these two are asked again here,
// never what follows that page. What went wrong is logged by its step and kind, in words fixed here:
// never an address, nor what the service wrote.
import { Clock, Effect, Predicate, Result } from "effect";

import type { OAuthRejected } from "./oauth-rejected.ts";
import type { OAuthUnavailable } from "./oauth-unavailable.ts";

/** What a start asks for: where it signs in, or an app of its own. */
export type StartStep = "addresses" | "registration";

/** What the system and the HTTP client call a connection that failed; any other is `other`. */
const NETWORK = new Set([
  "EAI_AGAIN",
  "ECONNREFUSED",
  "ECONNRESET",
  "EHOSTUNREACH",
  "ENETDOWN",
  "ENETUNREACH",
  "ENOTFOUND",
  "EPIPE",
  "ETIMEDOUT",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_SOCKET",
]);

/** Why a request got no answer. */
export interface NoAnswer {
  /** The connection's code, `timeout`, or `other`. */
  readonly network: string;
  /** No connection came about, so what was to be sent never left. */
  readonly unsent: boolean;
}

/** What the system does before anything can be sent. */
const BEFORE_SENDING = new Set(["connect", "getaddrinfo"]);

/**
 * Why a request got no answer, from the failure and its causes: the HTTP client wraps the system's
 * error a few deep, and the OAuth library a body that stopped half way. None when the service answered,
 * whatever it said.
 */
export const noAnswer = (failure: Error): NoAnswer | undefined => {
  let error: unknown = failure;
  for (let depth = 0; depth < 5; depth += 1) {
    if (error instanceof AggregateError) {
      // One for each address it was tried at.
      error = error.errors.at(0);
    }
    if (
      error instanceof Error &&
      (error.name === "TimeoutError" || error.name === "AbortError")
    ) {
      return { network: "timeout", unsent: false };
    }
    if (
      Predicate.hasProperty(error, "code") &&
      Predicate.isString(error.code) &&
      NETWORK.has(error.code)
    ) {
      return {
        network: error.code,
        unsent:
          Predicate.hasProperty(error, "syscall") &&
          Predicate.isString(error.syscall) &&
          BEFORE_SENDING.has(error.syscall),
      };
    }
    if (!Predicate.hasProperty(error, "cause")) {
      break;
    }
    error = error.cause;
  }
  // fetch fails with a TypeError of its own words; the OAuth library's carry a code.
  return failure instanceof TypeError && !Predicate.hasProperty(failure, "code")
    ? { network: "other", unsent: false }
    : undefined;
};

/** What is known of a failed request beside connect's own failure for it. */
export interface StartFailure {
  /** The OAuth error the service named, when it named one. */
  readonly code: OAuthRejected["code"] | undefined;
  readonly failure: OAuthRejected | OAuthUnavailable;
  /** Why no answer came, when none did. */
  readonly unanswered: NoAnswer | undefined;
  /** The answer's HTTP status, when one came. */
  readonly status: number | undefined;
}

/** How long a request that got no answer waits before it goes once more. */
const AGAIN_AFTER = "300 millis";

/**
 * How soon a request has to have failed to go once more. After a longer wait the page would give up
 * before the second one ends, and a connection that broke fails at once.
 */
const SOON_MS = 3000;

const mayGoAgain = (step: StartStep, { unanswered }: StartFailure) =>
  unanswered !== undefined && (step === "addresses" || unanswered.unsent);

/** Makes a start's request, once more where it got no answer, and logs how it went wrong. */
export const startRequest = <A>(
  step: StartStep,
  request: Effect.Effect<A, StartFailure>
) =>
  Effect.gen(function* started() {
    const asked = yield* Clock.currentTimeMillis;
    const first = yield* Effect.result(request);
    if (Result.isSuccess(first)) {
      return first.success;
    }
    const { failure } = first;
    const took = (yield* Clock.currentTimeMillis) - asked;
    if (took > SOON_MS || !mayGoAgain(step, failure)) {
      return yield* Effect.fail(failure);
    }
    yield* Effect.sleep(AGAIN_AFTER);
    const answer = yield* request;
    yield* Effect.logInfo("a sign-in server answered at the second try", {
      network: failure.unanswered?.network,
      step,
    });
    return answer;
  }).pipe(
    Effect.tapError(({ code, status, unanswered }) =>
      Effect.logWarning("a sign-in server gave no usable answer", {
        code,
        network: unanswered?.network,
        status,
        step,
      })
    ),
    Effect.mapError(({ failure }) => failure)
  );

/**
 * Whether the service answered and said no, and not only not now: by what renewal-answer.ts makes of the
 * same answer, which knows a limit and an outage from a refusal.
 */
export const saidNo = ({ failure }: Pick<StartFailure, "failure">): boolean =>
  failure._tag === "OAuthRejected" || failure.refusal !== undefined;
