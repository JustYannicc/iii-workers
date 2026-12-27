// What a request that asks for a change leaves open when its answer is missing or says nothing: whether
// the change was made. Shared by connect's own request code and the kit, so it imports neither.
import * as Predicate from "effect/Predicate";
import { neverLanded } from "iii-effect/client";
import type { AnySpec, CallFailed } from "iii-effect/contract";

import type { Saying } from "./said-spec.ts";
import { say } from "./said.ts";
import type { Said } from "./said.ts";

/**
 * Why a call of connect's function `asked` sent nothing, where that is certain: connect surely never took
 * it, and it can be made again, or it did not fit connect's contract, which is checked before anything is
 * done; with an `origin` that failure is of a call further in. Of any other failure this says nothing.
 */
export const whyUntaken = (
  failure: CallFailed,
  asked: AnySpec
): Said | undefined => {
  if (neverLanded(failure, asked)) {
    return say("kit.connect-not-asked");
  }
  return failure.code === "invalid_input" && failure.origin === undefined
    ? say("kit.request-unfit")
    : undefined;
};

/**
 * Whether a request asks for a change: any but a GET, and but a POST whose caller says that it only
 * reads. Of any other method `reads` is not believed.
 */
export const asksForChange = ({
  method,
  reads,
}: {
  readonly method: string;
  readonly reads?: boolean | undefined;
}) => method !== "GET" && !(method === "POST" && reads === true);

/** Connect's advice after a change nobody can tell of, for whoever knows nothing more exact. */
const ADVICE = "kit.redirected-write";
/** The phrases that put it after a reason. */
const JOINS = new Set(["said.joined", "said.then"]);

/** An answer's status, and its headers as connect passes them on: names in lower case. */
export interface Answered {
  readonly headers?: Readonly<Record<string, string>> | undefined;
  readonly status: number;
}

const NOT_IMPLEMENTED = 501;
const UNAVAILABLE = 503;

/**
 * Whether a server error says nothing of the change it answers: what stands in front of a service gives
 * up on it too (a 502, a 504), and a service can fail once it made the change. Two say that nothing was
 * done: a 501, for which the service cannot do such a request at all, and a 503 that says when to come
 * back. No error code does: gRPC's UNAVAILABLE, which Google sends with a 503, is not safe to repeat for
 * a change (https://grpc.io/docs/guides/status-codes/).
 */
export const failedOpenly = ({ headers, status }: Answered) =>
  status >= 500 &&
  status !== NOT_IMPLEMENTED &&
  !(status === UNAVAILABLE && headers?.["retry-after"] !== undefined);

/** Said after `first`, a whole sentence with its full stop: nobody can tell whether it was made. */
export const leftOpen = (first: Said) =>
  say("said.joined", { first, rest: say(ADVICE) });

/** The same after a reason that has no full stop yet. */
export const leftOpenAfter = (first: Said) =>
  say("said.then", { first, rest: say(ADVICE) });

/**
 * A failure's reason without connect's own advice to look first, for a worker that says more exactly
 * where to look. Whether the advice is there is what the phrase says (`said`), so words a worker wrote
 * itself stay whole; so does a reason from a connect that words it otherwise.
 */
export const withoutAdvice = ({
  reason,
  said,
}: {
  readonly reason: string;
  readonly said?: Saying | undefined;
}): string => {
  const rest =
    said !== undefined && JOINS.has(said.id) ? said.args.rest : undefined;
  const advice = say(ADVICE).text;
  return Predicate.isObject(rest) &&
    rest.id === ADVICE &&
    reason.endsWith(advice)
    ? reason.slice(0, -advice.length).trimEnd()
    : reason;
};
