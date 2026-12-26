// What a token endpoint's refusal of a renewal says, the same for an OAuth server, AWS Identity
// Center and Amazon. Only one that names an error that ends a sign-in, or a 401, ends it. A 403 that
// names none may be a firewall's, any other refusal may be a mistake that passes, and a limit or an
// outage says nothing at all: credentials.ts says what each of them counts for. AWS and Amazon each say
// it in one more way, which identity-center.ts and amazon.ts read.

/** The errors after which asking again cannot help: the grant, the client or the consent is gone. */
export const FINAL = new Set([
  "access_denied",
  "expired_token",
  "invalid_client",
  "invalid_grant",
  "unauthorized_client",
  // What GitHub and Slack call an invalid grant.
  "bad_refresh_token",
  "bad_verification_code",
  "invalid_code",
  "invalid_refresh_token",
  // Connect's own: the token answer held none for the person.
  "no_person_token",
]);

/** The errors that say only to come back later, by OAuth's names, AWS's and connect's own. */
const PASSING = new Set([
  "authorization_pending",
  "fatal_error",
  "internal_error",
  "internal_failure",
  "internal_server",
  "limit_exceeded",
  "rate_limited",
  "ratelimited",
  "request_aborted",
  "request_limit_exceeded",
  "request_timeout",
  "server_error",
  "service_unavailable",
  "slow_down",
  "temporarily_unavailable",
  "throttled",
  "throttling",
  "too_many_requests",
  // Connect's own: an answer it could not read with certainty.
  "unreadable_answer",
]);

/**
 * An error's name as OAuth writes one: AWS names the same errors as exceptions, some behind a
 * namespace (`com.amazonaws.ssooidc#InvalidGrantException`), and Amazon without underscores.
 */
export const errorName = (raw: string): string =>
  raw
    .trim()
    .replace(/^.*#/u, "")
    .replace(/Exception$/u, "")
    .replaceAll(/(?<=[a-z\d])(?=[A-Z])/gu, "_")
    .toLowerCase();

export type RenewalRefusal =
  /** The sign-in is over: only the person can start another. */
  | "ended"
  /** A 403 that names no error that ends it. */
  | "bare_403"
  /** Answered with a no of another kind. */
  | "refused"
  /** A limit, an outage, or no answer about the sign-in at all. */
  | "passing";

const UNAUTHORIZED = 401;
const FORBIDDEN = 403;
const TIMED_OUT = 408;
const TOO_MANY = 429;

export const judgeRenewal = ({
  error,
  limited,
  status,
}: {
  /** The error the answer names, as it writes it. */
  readonly error: string | undefined;
  /** Its headers say when to come back, or that no calls are left. */
  readonly limited: boolean;
  readonly status: number;
}): RenewalRefusal => {
  const name = error === undefined ? "" : errorName(error);
  if (FINAL.has(name) || status === UNAUTHORIZED) {
    return "ended";
  }
  if (
    limited ||
    status < 400 ||
    status >= 500 ||
    status === TIMED_OUT ||
    status === TOO_MANY ||
    PASSING.has(name)
  ) {
    return "passing";
  }
  return status === FORBIDDEN ? "bare_403" : "refused";
};
