// Why a call to the router failed, in the reasons callers branch on, and whether it was billed.
import type { CallFailed } from "iii-effect/contract";

import type { Reason } from "./contracts.ts";

// What the router's failures say, matched on words and on status codes named as such, never on
// any number in a message ("512 characters" is no server error).
const QUOTA =
  /quota|credit|insufficient|rate.?limit|too many requests|\b429\b/iu;
const KEY =
  /api.?key|unauthori[sz]ed|forbidden|authenticat|(?:status|http)\D{0,3}40[13]\b/iu;
const DOWN =
  /no_speech_provider|unknown_provider|not registered|unavailable|unreachable|connection|timed? ?out|(?:status|http)\D{0,3}5\d\d\b/iu;
const BAD_TEXT =
  /text|invalid|too long|unsupported|(?:status|http)\D{0,3}4(?:00|22)\b/iu;

/** The router's own codes (`router/<code>`), which say more than any message. */
const ROUTER_CODES: ReadonlyMap<string, Reason> = new Map<string, Reason>([
  ["ambiguous_model", "failed"],
  ["bad_provider_response", "failed"],
  ["capacity_exceeded", "quota"],
  ["context_overflow", "bad_text"],
  ["invalid_request", "failed"],
  ["no_provider_for_model", "provider_down"],
  ["no_speech_provider", "provider_down"],
  ["not_configured", "provider_down"],
  ["provider_auth_expired", "key"],
  ["provider_rate_limited", "quota"],
  ["provider_rejected", "bad_text"],
  ["provider_transient", "provider_down"],
  ["provider_unavailable", "provider_down"],
  ["unknown_provider", "provider_down"],
]);

/** The router code a failure names, in its code or its message. */
export const routerCode = (failed: CallFailed) =>
  /router\/(?<code>[a-z_]+)/u.exec(`${failed.code} ${failed.message}`)?.groups
    ?.code;

/** Why the router refused, in the words callers branch on: its own code first, else its words. */
export const reasonOf = (failed: CallFailed): Reason => {
  if (failed.code === "invalid_output") {
    return "failed";
  }
  if (failed.code === "TIMEOUT" || failed.code === "function_not_found") {
    return "provider_down";
  }
  const coded = ROUTER_CODES.get(routerCode(failed) ?? "");
  if (coded !== undefined) {
    return coded;
  }
  const said = `${failed.code} ${failed.message}`;
  const matched = (
    [
      [QUOTA, "quota"],
      [KEY, "key"],
      [DOWN, "provider_down"],
      [BAD_TEXT, "bad_text"],
    ] as const
  ).find(([pattern]) => pattern.test(said));
  return matched?.[1] ?? "failed";
};

/**
 * Whether a failed call may still have been billed: a provider answered and the router could
 * not use the answer (`router/bad_provider_response`), this worker could not read it, or the call
 * was sent and then timed out or was cut off, so its provider may well have spoken.
 */
export const answeredAnyway = (failed: CallFailed) =>
  failed.code === "invalid_output" ||
  routerCode(failed) === "bad_provider_response" ||
  ((failed.code === "TIMEOUT" || failed.code === "interrupted") &&
    !/was not sent/u.test(failed.message)) ||
  // The router's own time limit for the provider ran out: the provider had the text.
  (failed.code === "invocation_failed" && /timed out/iu.test(failed.message));
