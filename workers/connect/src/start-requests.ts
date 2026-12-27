// The requests a sign-in's start makes before its person sees a page: where the service's addresses are,
// and an app of its own where the service takes one. One that got no answer goes once more, since a
// connection that broke is over a moment later and the person is waiting; but a registration only when
// it surely never arrived, or the service would keep a second app. Nothing after that page is ever sent
// twice: a code and a refresh token count once. What went wrong is logged by
// its step and kind, in words fixed here: never an address, nor what the service wrote.
import { Effect, Predicate } from "effect";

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

/** The connection's code behind a failure: the HTTP client wraps the system's error, a few deep. */
const networkCode = (failure: Error): string | undefined => {
  let error: unknown = failure;
  for (let depth = 0; depth < 5; depth += 1) {
    if (error instanceof AggregateError) {
      // One for each address it was tried at.
      error = error.errors.at(0);
    }
    if (
      Predicate.hasProperty(error, "code") &&
      Predicate.isString(error.code) &&
      NETWORK.has(error.code)
    ) {
      return error.code;
    }
    if (!Predicate.hasProperty(error, "cause")) {
      return undefined;
    }
    error = error.cause;
  }
  return undefined;
};

/**
 * Why a request got no answer: a connection's code, `timeout`, or `other`. None when the service
 * answered, whatever it said.
 */
export const noAnswer = (error: Error): string | undefined => {
  if (error.name === "TimeoutError" || error.name === "AbortError") {
    return "timeout";
  }
  // fetch fails with a TypeError of its own words; the OAuth library's carry a code.
  return (
    networkCode(error) ??
    (error instanceof TypeError && !Predicate.hasProperty(error, "code")
      ? "other"
      : undefined)
  );
};

/** What is known of a failed request beside connect's own failure for it. */
export interface StartFailure {
  readonly failure: OAuthRejected | OAuthUnavailable;
  /** Why no answer came, when none did. */
  readonly network: string | undefined;
  /** The answer's HTTP status, when one came. */
  readonly status: number | undefined;
}

/** How long a request that got no answer waits before it goes once more. */
const AGAIN_AFTER = "300 millis";

/** No connection came about, so what was to be sent never left. */
const NEVER_ARRIVED = new Set([
  "EAI_AGAIN",
  "ECONNREFUSED",
  "EHOSTUNREACH",
  "ENETDOWN",
  "ENETUNREACH",
  "ENOTFOUND",
  "UND_ERR_CONNECT_TIMEOUT",
]);

/** One that waited its whole time is not asked again: the person waits already. */
const goesAgain =
  (step: StartStep) =>
  ({ network }: StartFailure) =>
    network !== undefined &&
    network !== "timeout" &&
    (step === "addresses" || NEVER_ARRIVED.has(network));

/** Makes a start's request, once more where it got no answer, and logs how it went wrong. */
export const startRequest = <A>(
  step: StartStep,
  request: Effect.Effect<A, StartFailure>
) =>
  request.pipe(
    Effect.catchIf(goesAgain(step), ({ network }) =>
      Effect.sleep(AGAIN_AFTER).pipe(
        Effect.andThen(request),
        Effect.tap(() =>
          Effect.logInfo("a sign-in's start was answered at the second try", {
            network,
            step,
          })
        )
      )
    ),
    Effect.tapError(({ failure, network, status }) =>
      Effect.logWarning("a sign-in's start failed", {
        code: failure._tag === "OAuthRejected" ? failure.code : undefined,
        network,
        status,
        step,
      })
    ),
    Effect.mapError(({ failure }) => failure)
  );

/** Statuses that ask for patience, and are no refusal. */
const LATER = new Set([408, 425, 429]);

/** Whether the service answered and said no: asking the same again changes nothing. */
export const saidNo = ({ status }: Pick<StartFailure, "status">): boolean =>
  status !== undefined && status >= 400 && status < 500 && !LATER.has(status);
