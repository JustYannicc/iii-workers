// Why Google, or connect before it, did not do what was asked, sorted by what to do about it: try
// the next account, ask for one API at a time, or come back later. Never Google's words.
import { Schema } from "effect";

import { RefusalKind } from "./apis.contracts.ts";
import type { enabling } from "./service.ts";

type SendFailure = typeof enabling.Failure.Type;

/** Why an API was not switched on, or an account was passed over. */
export const RefusalFields = Schema.Struct({
  code: Schema.optionalKey(Schema.String),
  kind: RefusalKind,
  reason: Schema.String,
  status: Schema.optionalKey(Schema.Int),
});
export type Refusal = typeof RefusalFields.Type;

/** Google's codes for a spent quota, which some of its APIs answer with a 403. */
const SPENT = new Set([
  "RESOURCE_EXHAUSTED",
  "dailyLimitExceeded",
  "quotaExceeded",
  "rateLimitExceeded",
  "userRateLimitExceeded",
]);

const kindOf = (status: number, code: string | undefined): Refusal["kind"] => {
  // A redirect refuses nothing: nobody can tell what became of a change it answers.
  const passes =
    status < 400 ||
    status === 408 ||
    status === 409 ||
    status === 429 ||
    status >= 500;
  if (passes || (code !== undefined && SPENT.has(code))) {
    return "failed";
  }
  return status === 403 ? "not_allowed" : "refused";
};

export const refusalOf = (failure: SendFailure): Refusal => {
  if (failure._tag === "ServiceRefused") {
    const { code, reason, status } = failure;
    const refusal = { kind: kindOf(status, code), reason, status };
    return code === undefined ? refusal : { ...refusal, code };
  }
  if (failure._tag === "AccountNotFound") {
    const reason = "Connect no longer has this account.";
    return { kind: "sign_in_needed", reason };
  }
  if (failure._tag === "AnswerTooLarge") {
    return { kind: "failed", reason: "Google's answer was too large." };
  }
  const kind = failure._tag === "SignInRequired" ? "sign_in_needed" : "failed";
  return { kind, reason: failure.reason };
};

/** google.rpc.Code by its number, as a finished operation's error gives it. */
const RPC_CODES = [
  "OK",
  "CANCELLED",
  "UNKNOWN",
  "INVALID_ARGUMENT",
  "DEADLINE_EXCEEDED",
  "NOT_FOUND",
  "ALREADY_EXISTS",
  "PERMISSION_DENIED",
  "RESOURCE_EXHAUSTED",
  "FAILED_PRECONDITION",
  "ABORTED",
  "OUT_OF_RANGE",
  "UNIMPLEMENTED",
  "INTERNAL",
  "UNAVAILABLE",
  "DATA_LOSS",
  "UNAUTHENTICATED",
];
/** The codes that say to try the same again later. */
const PASSING = new Set([
  "ABORTED",
  "CANCELLED",
  "DEADLINE_EXCEEDED",
  "INTERNAL",
  "RESOURCE_EXHAUSTED",
  "UNAVAILABLE",
]);

/** Whether a refusal, as a report keeps it, passes by itself: a spent quota, no answer, a sign-in. */
export const isPassing = ({
  code,
  status,
}: Pick<Refusal, "code" | "status">): boolean =>
  status === undefined
    ? code === undefined || PASSING.has(code)
    : kindOf(status, code) === "failed";

/** What a finished operation's error says. */
export const operationRefusal = (error: { readonly code: number }): Refusal => {
  const code = RPC_CODES[error.code] ?? "UNKNOWN";
  const reason = "Google began switching it on and then gave up.";
  if (code === "PERMISSION_DENIED") {
    return { code, kind: "not_allowed", reason };
  }
  return { code, kind: PASSING.has(code) ? "failed" : "refused", reason };
};
