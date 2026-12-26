/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// "Across every connected account": a search or an agenda that asks each Google account with the
// service turned on, and says which accounts it could not ask. Connect answers one account per
// request, so the fan-out is here.
import {
  isServiceAccount,
  listAccounts,
  ServiceUnavailable,
} from "connect/contracts";
import { QuestionOpen } from "connect/tool-contract";
import { Effect, Predicate, Result, Schema } from "effect";
import { call, EvlogLogger } from "iii-effect";

/** The suite every Google service belongs to; connect keeps its accounts under this id. */
const SUITE = "google";

/** How a result is named when nothing names the account that answered. */
const DEFAULT = "(default)";

/** An account a fan-out could not ask, and why. */
export const Missed = Schema.Struct({
  account: Schema.String,
  reason: Schema.String,
  sign_in_url: Schema.optionalKey(
    Schema.String.annotate({
      description: "When a person has to sign in again: the link to open.",
    })
  ),
});
export type Missed = typeof Missed.Type;

/** What a fan-out answers: each account's result, and the accounts it could not ask. */
export interface Fanned<A> {
  readonly results: readonly { readonly account: string; readonly value: A }[];
  readonly missed: readonly Missed[];
}

export interface FanOptions {
  /** How many accounts are asked at once; 4 unless given. */
  readonly concurrency?: number;
}

const isQuestion = Schema.is(QuestionOpen);

const signInOf = (failure: unknown): { sign_in_url?: string } =>
  Predicate.hasProperty(failure, "sign_in_url") &&
  typeof failure.sign_in_url === "string"
    ? { sign_in_url: failure.sign_in_url }
    : {};

/**
 * Run `ask` for one account, or for every Google account that has `service` turned on.
 *
 * - `account` named: only that one, and its failure is the caller's failure.
 * - none named: every connected account with the service on. One that fails, or waits for a
 *   person, is listed in `missed` (with its sign-in link when it has one) and the rest still
 *   answer. A question a service asks the person first (`QuestionOpen`) is the caller's failure
 *   too, whichever account it is for. When no account has the service on, `ask` runs once for the account connect lists as
 *   default (without a name when none is), so connect's own `SignInRequired` or `AccountNotFound`,
 *   with its sign-in link, reaches the caller; should it answer (the service was turned on since the
 *   listing), the result names that account. When every
 *   account asked failed, the first failure is the caller's: an empty result would read as
 *   "nothing found". When every account waits for a person, nothing was asked, and the result is
 *   empty with each account in `missed`.
 */
export const everyAccount = Effect.fn("everyAccount")(function* fan<
  A,
  E extends { readonly message: string },
  R,
>(
  service: string,
  account: string | undefined,
  ask: (account: string | undefined) => Effect.Effect<A, E, R>,
  options: FanOptions = {}
) {
  const log = yield* EvlogLogger;
  if (account !== undefined) {
    const value = yield* ask(account);
    return { missed: [], results: [{ account, value }] };
  }
  const { accounts: rows } = yield* call(listAccounts, { service: SUITE }).pipe(
    Effect.catchTag("CallFailed", ({ message }) =>
      Effect.fail(
        new ServiceUnavailable({
          reason: `connect did not answer: ${message}`,
          service,
        })
      )
    )
  );
  const accounts = rows.filter(isServiceAccount);
  const on = accounts.filter((each) => each.services.includes(service));
  if (on.length === 0) {
    // Connect would use the account it lists as default: ask it by name, so the result names the
    // account that answered and a caller can pass it back. With none listed as default, ask with
    // no name and connect's own AccountNotFound, with its link, reaches the caller.
    const listed = accounts.find((each) => each.default);
    const value = yield* ask(listed?.account);
    return {
      missed: [],
      results: [{ account: listed?.account ?? DEFAULT, value }],
    };
  }
  const waiting: Missed[] = on
    .filter((each) => each.status !== "connected")
    .map((each) => ({
      account: each.account,
      reason: each.reason ?? "needs a person to sign in again",
      sign_in_url: each.sign_in_url,
    }));
  const connected = on.filter((each) => each.status === "connected");
  const answers = yield* Effect.forEach(
    connected,
    (each) =>
      Effect.result(ask(each.account)).pipe(
        Effect.map((result) => ({ account: each.account, result }))
      ),
    { concurrency: options.concurrency ?? 4 }
  );
  // A question for the person waits only as the function's own failure: as one account's note
  // among the missed, nobody would be asked.
  for (const { result } of answers) {
    if (Result.isFailure(result) && isQuestion(result.failure)) {
      return yield* Effect.fail(result.failure);
    }
  }
  const results: { account: string; value: A }[] = [];
  const failed: Missed[] = [];
  let first: E | undefined;
  for (const { account: name, result } of answers) {
    if (result._tag === "Success") {
      results.push({ account: name, value: result.success });
    } else {
      first ??= result.failure;
      failed.push({
        account: name,
        reason: result.failure.message,
        ...signInOf(result.failure),
      });
    }
  }
  // Account names only, never who they belong to: the kit's own `<service>.account` on the event
  // names just one of the accounts asked, so the whole fan-out is here.
  log.set({
    accounts: {
      answered: results.map((each) => each.account),
      failed: failed.map((each) => each.account),
      waiting: waiting.map((each) => each.account),
    },
  });
  if (results.length === 0 && first !== undefined) {
    return yield* Effect.fail(first);
  }
  return { missed: [...waiting, ...failed], results };
});
