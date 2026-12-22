// A missed check tells us nothing about the account. Keep its clock separate from checked_at.
import { Predicate, Schema } from "effect";

import type { AccountRecord } from "./accounts.ts";
import type { Saying } from "./said-spec.ts";

export const CheckRetry = Schema.Struct({
  attempts: Schema.Int,
  next: Schema.Finite,
  store: Schema.Boolean,
  early: Schema.Boolean,
});

export type Wake = "start" | "store" | "timer";

export const retryDue = (
  retry: typeof CheckRetry.Type,
  at: number,
  wake: Wake
) =>
  wake === "start" ||
  at >= retry.next ||
  (wake === "store" && retry.store && !retry.early);

export const missedCheck = (
  record: AccountRecord,
  failure: Saying,
  at: number,
  wake: Wake
): typeof CheckRetry.Type | undefined => {
  const store =
    failure.id === "credentials.store-silent" ||
    failure.id === "oauth.store-silent" ||
    failure.id === "input-functions.store-silent";
  if (!store && failure.id !== "check.offline") {
    return;
  }
  const attempts = Math.min((record.check_retry?.attempts ?? 0) + 1, 5);
  return {
    attempts,
    // One early try per pause. A readable key beside a permanently unreadable one
    // must not turn every successful read into another round.
    early: wake === "store",
    next: at + Math.min(2 ** (attempts - 1), 15) * 60_000,
    store,
  };
};

// The HTTP client wraps fetch's error, which wraps the OS error. A timeout, a refused
// connection or an unreadable response could be the provider. Keep its normal schedule.
export const offline = (
  failure: Error | { readonly _tag: string }
): boolean => {
  let error: unknown = failure;
  for (let depth = 0; depth < 4; depth += 1) {
    if (
      Predicate.hasProperty(error, "code") &&
      (error.code === "ENETDOWN" ||
        error.code === "ENETUNREACH" ||
        error.code === "EHOSTUNREACH" ||
        error.code === "EAI_AGAIN")
    ) {
      return true;
    }
    if (!Predicate.hasProperty(error, "cause")) {
      return false;
    }
    error = error.cause;
  }
  return false;
};
