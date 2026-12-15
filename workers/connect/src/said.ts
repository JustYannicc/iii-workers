// What connect says about a service's refusal: words of its own for the answer's status and for
// an OAuth error code, never the service's own message. A message (a body, `message`,
// `error_description`) may echo a code, a token or a key in a form no filter knows, so none of it
// reaches a failure, a page or a wide event.

/** What each status means, in connect's words. */
const STATUS = new Map<number, string>([
  [400, "did not accept the request"],
  [401, "refused the sign-in"],
  [402, "wants a payment first"],
  [403, "does not allow this"],
  [404, "has nothing there"],
  [405, "does not take this method there"],
  [409, "found it changed meanwhile"],
  [410, "has removed it"],
  [413, "found what was sent too large"],
  [415, "does not take what was sent in that form"],
  [422, "could not process what was sent"],
  [429, "is too busy to answer now"],
]);

/** What a status means, in connect's words: `has nothing there`. */
export const statusMeant = (status: number): string =>
  STATUS.get(status) ??
  (status >= 500 ? "had trouble answering" : "refused the request");

/** A status with what it means: `HTTP 404, has nothing there`. */
export const statusSaid = (status: number): string =>
  `HTTP ${status}, ${statusMeant(status)}`;

/** The OAuth error codes connect knows (RFC 6749, 8628 and what GitHub and Slack send), in its words. */
const CODES = new Map<string, string>([
  ["access_denied", "the person declined"],
  ["authorization_pending", "the sign-in is not finished yet"],
  ["bad_refresh_token", "the renewal was refused or has run out"],
  ["bad_verification_code", "the sign-in code was refused or has run out"],
  ["expired_token", "the sign-in ran out"],
  ["invalid_client", "the app's client was refused"],
  ["invalid_code", "the sign-in code was refused or has run out"],
  ["invalid_grant", "the sign-in or its renewal was refused or has run out"],
  ["invalid_refresh_token", "the renewal was refused or has run out"],
  ["invalid_request", "the request was not accepted"],
  ["invalid_scope", "a permission asked for was refused"],
  ["server_error", "the service had trouble"],
  ["slow_down", "the service asks to be asked less often"],
  ["temporarily_unavailable", "the service is not available right now"],
  ["unauthorized_client", "the app may not sign in this way"],
  ["unsupported_grant_type", "the service does not sign in this way"],
  // Connect's own, for a token answer it cannot use.
  ["no_person_token", "the answer held no token for the person"],
  ["unreadable_answer", "the token answer could not be read with certainty"],
]);

/** A code connect keeps: a short word of letters and underscores, which cannot carry a key. */
const KEPT_CODE = /^[a-z_]{1,32}$/u;

/**
 * A service's error code as connect keeps it: lowercased, and only while it is a short word of
 * letters and underscores, else `unknown`. Logic may branch on it; it holds nothing of a key.
 */
export const codeOf = (raw: string | undefined): string => {
  const code = raw?.trim().toLowerCase() ?? "";
  return KEPT_CODE.test(code) ? code : "unknown";
};

/** An OAuth error code in connect's words, with the code itself when connect has none for it. */
export const codeSaid = (code: string): string =>
  CODES.get(code) ?? `the service refused (${codeOf(code)})`;
