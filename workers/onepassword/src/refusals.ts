// Why a backend call is refused, in the words the secrets worker reads: one code and one fixed
// sentence each. Nothing here quotes a value or what the SDK said.
import { Data } from "effect";

import type { FailureKind, ItemStore, StoreFailed } from "./store.ts";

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
  caller_refused: ["CALLER_REFUSED", "Only iii call may list items."],
  index_unavailable: [
    "INDEX_UNAVAILABLE",
    "The secrets worker could not supply a complete list of references.",
  ],
  caller_unknown: [
    "CALLER_LOOKUP_FAILED",
    "Could not identify the calling worker: engine::workers::info failed.",
  ],
  connect_server_address_invalid: [
    "ONEPASSWORD_UNAVAILABLE",
    "OP_CONNECT_HOST is not an address a 1Password Connect server may be reached at: only an origin, over https, or over http to this machine (127.0.0.1, [::1] or localhost).",
  ],
  connect_server_unreachable: [
    "ONEPASSWORD_UNAVAILABLE",
    "The 1Password Connect server OP_CONNECT_HOST names could not be reached, or answered with an error. The service account is not used in its place.",
  ],
  copies_not_offered: [
    "COPIES_NOT_OFFERED",
    "The onepassword worker's `copy_keys` setting is off.",
  ],
  create_unconfirmed: [
    "ONEPASSWORD_CREATE_UNCONFIRMED",
    "The 1Password Connect server gave no clear answer to the new item: it may have been made. onepassword::items lists it if it was.",
  ],
  forbidden: [
    "SECRET_FORBIDDEN",
    "Only the secrets worker may call this function.",
  ],
  not_understood: [
    "ONEPASSWORD_UNAVAILABLE",
    "1Password answered in a way this worker does not know, most likely a refusal. If it stays, check the token and its access to the vault at 1Password.",
  ],
  not_synced: [
    "ONEPASSWORD_NOT_SYNCED",
    "The new item was made but did not read back from the 1Password Connect server in time, so it is not used and is being removed.",
  ],
  key_empty: ["VALUE_MISSING", "That item holds no key."],
  key_not_found: [
    "KEY_NOT_FOUND",
    "No key a person put in the vault is at that id.",
  ],
  keys_not_offered: [
    "KEYS_NOT_OFFERED",
    "The onepassword worker's `offer_keys` setting is off.",
  ],
  keys_forbidden: [
    "KEYS_FORBIDDEN",
    "Only the connect worker may call this function.",
  ],
  keeper_away: [
    "KEEPER_AWAY",
    "The program that keeps your logins did not answer. Type it yourself.",
  ],
  keeper_code_first: [
    "CODE_BEFORE_PASSWORD",
    "A one-time code only goes right after the password of the same login.",
  ],
  keeper_elsewhere: [
    "LOGIN_FOR_OTHER_ADDRESS",
    "There is a login for another address of this site, but none for this one. Type it yourself.",
  ],
  keeper_held_back: [
    "LOGIN_HELD_BACK",
    "There is a login for this page, but it is held back. Type it yourself.",
  ],
  keeper_stopped: [
    "LOGINS_HELD_BACK",
    "Logins for very many different sites were asked for within an hour, so iii holds back further ones for a while. Type it yourself.",
  ],
  login_not_for_page: [
    "LOGIN_NOT_FOR_PAGE",
    "No login of the logins vault is at that id for that page.",
  ],
  login_not_told: [
    "LOGIN_NOT_TOLD",
    "iii could not tell you about this sign-in first, so it did not use the login. Type it yourself.",
  ],
  login_part_missing: [
    "LOGIN_PART_MISSING",
    "That login does not hold what was asked for.",
  ],
  logins_held_back: [
    "LOGINS_HELD_BACK",
    "Five other logins were used within the last hour, so iii holds back every further one for now. Wait a while, or type it yourself.",
  ],
  logins_forbidden: [
    "LOGINS_FORBIDDEN",
    "Only the browser worker may call this function.",
  ],
  page_not_safe: [
    "PAGE_NOT_SAFE",
    "A login is only offered on a page over https.",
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

/** The same refusals through a 1Password Connect server, where the words name another token. */
const THROUGH_CONNECT_SERVER: Partial<Record<Problem, string>> = {
  auth_failed:
    "The 1Password Connect server refused the Connect token: it is wrong, expired or revoked. The service account is not used in its place.",
  permission_denied: "The Connect token may not do this in that vault.",
  rate_limited:
    "The 1Password Connect server said too many requests; try again later.",
  token_file_exposed:
    "The file OP_CONNECT_TOKEN_FILE names could be read or replaced by another user (a symbolic link, another owner, group or other rights on it, or a folder others may write to), so its token is not used; make it this user's own, mode 600, in a folder only this user writes to.",
  token_missing:
    "No Connect token: OP_CONNECT_TOKEN is unset and the file OP_CONNECT_TOKEN_FILE names holds none. The service account is not used in its place.",
  unreachable:
    "The 1Password Connect server could not be asked in time, after the requests before this one. Try again. The service account is not used in its place.",
  vault_not_found:
    "The Connect token sees no vault with the name or id in the `vault` setting.",
};

/** A refusal as it is answered: its code, and its sentence for the way 1Password is reached. */
export const saidOf = (problem: Problem, { through }: ItemStore) => {
  const [code, message] = PROBLEMS[problem];
  return {
    code,
    message:
      through === undefined
        ? message
        : (THROUGH_CONNECT_SERVER[problem] ?? message),
  };
};

export class Refused extends Data.TaggedError("Refused")<{
  readonly problem: Problem;
  /** For the person, in the words of the program that keeps the logins. */
  readonly words?: string | undefined;
}> {}

const BY_KIND: Readonly<Record<FailureKind, Problem>> = {
  auth: "auth_failed",
  conflict: "conflict",
  connect_server_address_invalid: "connect_server_address_invalid",
  connect_server_unreachable: "connect_server_unreachable",
  create_unconfirmed: "create_unconfirmed",
  not_found: "secret_not_found",
  not_synced: "not_synced",
  not_understood: "not_understood",
  other: "unreachable",
  permission: "permission_denied",
  rate_limited: "rate_limited",
  token_changed: "unreachable",
  token_file_exposed: "token_file_exposed",
  token_missing: "token_missing",
};

/** A store failure as a problem; `notFound` says what was missing. */
export const refusedBy =
  (notFound: Problem) =>
  (failure: StoreFailed): Refused =>
    new Refused({
      problem: failure.kind === "not_found" ? notFound : BY_KIND[failure.kind],
    });
