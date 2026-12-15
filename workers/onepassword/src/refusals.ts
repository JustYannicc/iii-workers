// Why a backend call is refused, in the words the secrets worker reads: one code and one fixed
// sentence each. Nothing here quotes a value or what the SDK said.
import { Data } from "effect";

import type { FailureKind, StoreFailed } from "./store.ts";

/** Why a call was refused. Each is one code and one fixed sentence. */
export const PROBLEMS = {
  auth_failed: [
    "BACKEND_AUTH_FAILED",
    "1Password refused the service account token: it is wrong, expired or revoked.",
  ],
  conflict: [
    "ONEPASSWORD_UNAVAILABLE",
    "1Password refused the write: another change to the vault was made at the same moment. Try again.",
  ],
  caller_refused: [
    "CALLER_REFUSED",
    "Only the console and iii call may list items.",
  ],
  index_unavailable: [
    "INDEX_UNAVAILABLE",
    "The secrets worker could not supply a complete list of references.",
  ],
  caller_unknown: [
    "CALLER_LOOKUP_FAILED",
    "Could not identify the calling worker: engine::workers::list failed.",
  ],
  forbidden: [
    "SECRET_FORBIDDEN",
    "Only the secrets worker may call this function.",
  ],
  permission_denied: [
    "PERMISSION_DENIED",
    "The service account may not do this in that vault.",
  ],
  rate_limited: [
    "RATE_LIMITED",
    "1Password's rate limit for the service account is reached; try again later.",
  ],
  reference_invalid: [
    "REFERENCE_INVALID",
    "The reference is not one this worker gave out.",
  ],
  secret_not_found: [
    "SECRET_NOT_FOUND",
    "No item of this worker's is at that reference.",
  ],
  token_file_exposed: [
    "BACKEND_AUTH_FAILED",
    "The file OP_SERVICE_ACCOUNT_TOKEN_FILE names could be read or replaced by another user (a symbolic link, another owner, group or other rights on it, or a folder others may write to), so its token is not used; make it this user's own, mode 600, in a folder only this user writes to.",
  ],
  token_missing: [
    "BACKEND_AUTH_FAILED",
    "No service account token: OP_SERVICE_ACCOUNT_TOKEN is unset and the file OP_SERVICE_ACCOUNT_TOKEN_FILE names holds none.",
  ],
  unreachable: [
    "ONEPASSWORD_UNAVAILABLE",
    "1Password could not be reached, or answered with an error.",
  ],
  value_missing: [
    "VALUE_MISSING",
    "The item at that reference has no password field.",
  ],
  vault_ambiguous: [
    "VAULT_AMBIGUOUS",
    "More than one vault has the name in the `vault` setting; set its id instead.",
  ],
  vault_not_found: [
    "VAULT_NOT_FOUND",
    "The service account sees no vault with the name or id in the `vault` setting.",
  ],
  vault_not_set: [
    "VAULT_NOT_SET",
    "The onepassword worker's `vault` setting is empty.",
  ],
} as const satisfies Record<string, readonly [string, string]>;

export type Problem = keyof typeof PROBLEMS;

export class Refused extends Data.TaggedError("Refused")<{
  readonly problem: Problem;
  /** The SDK error's class name, when it has one of its own. */
  readonly cause?: string | undefined;
}> {}

const BY_KIND: Readonly<Record<FailureKind, Problem>> = {
  auth: "auth_failed",
  conflict: "conflict",
  not_found: "secret_not_found",
  other: "unreachable",
  permission: "permission_denied",
  rate_limited: "rate_limited",
  token_file_exposed: "token_file_exposed",
  token_missing: "token_missing",
};

/** A store failure as a problem; `notFound` says what was missing. */
export const refusedBy =
  (notFound: Problem) =>
  (failure: StoreFailed): Refused =>
    new Refused({
      cause: failure.cause,
      problem: failure.kind === "not_found" ? notFound : BY_KIND[failure.kind],
    });
