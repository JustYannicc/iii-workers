// Which figures from before may stay on the Models page, and when. The page shows what it last read
// at once when the person comes back, with its age, until this visit's answer is there. A read that
// only got no answer leaves them. Anything else, a failure this file does not know included, may
// mean that they are no longer the person's to see, so it clears them. iii-effect-ui's own
// `noAnswer` also lets a crash of the function pass, which this page does not.
import type * as AsyncResult from "effect/reactivity/AsyncResult";
import { standingOf } from "iii-effect-ui";
import type { Visit } from "iii-effect-ui";
import { CallFailed } from "iii-effect/contract";
import type { FunctionSpec } from "iii-effect/contract";

import type { balanceExplain } from "../../src/balance-contract.ts";
import type { accountsList } from "../../src/contracts.ts";

type FailureOf<Contract> =
  Contract extends FunctionSpec<infer _Input, infer _Output, infer Failure>
    ? CallFailed | Failure
    : never;

const NO_ANSWER: ReadonlySet<string> = new Set([
  "TIMEOUT",
  "function_not_found",
  "interrupted",
]);

/** Whether a call was too slow, or its worker away or gone meanwhile. */
export const noAnswer = (failure: Error): boolean =>
  failure instanceof CallFailed && NO_ANSWER.has(failure.code);

const SERVER_ERROR = 500;

/** Whether the proxy behind the account list is only away. */
export const accountsAway = (
  failure: FailureOf<typeof accountsList>
): boolean =>
  noAnswer(failure) ||
  failure._tag === "InstanceUnreachable" ||
  (failure._tag === "UnexpectedAnswer" && failure.status >= SERVER_ERROR);

const BALANCE_AWAY: ReadonlySet<string> = new Set([
  "InstanceUnreachable",
  "state_failed",
]);

/** Whether what the balancer reads, the proxy or its own store, is only away. */
export const balanceAway = (
  failure: FailureOf<typeof balanceExplain>
): boolean =>
  noAnswer(failure) ||
  (failure._tag === "BalanceFailed" && BALANCE_AWAY.has(failure.reason));

/**
 * Whether what `result` shows was read before this visit: shown with its age, never acted on. Once
 * this visit has an answer, reading again changes nothing here.
 */
export const fromBefore = <A, E>(
  result: AsyncResult.AsyncResult<A, E>,
  visit: Visit
): boolean => {
  const standing = standingOf(result, visit);
  return "at" in standing && standing.at < visit.began;
};
