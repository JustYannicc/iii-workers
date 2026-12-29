import { wasNotSent } from "connect/service";
import { Effect, Schema } from "effect";

// What came of one change of several, so that an answer can say which were made, which were not
// and which nobody knows of: an answer that got lost says nothing about the change.
import type { service } from "./service.ts";

type Failure = (typeof service.Failure)["Type"];

/** Failures before anything was asked of Gmail, which a person has to clear. */
const NOT_ASKED = new Set(["AccountNotFound", "SignInRequired"]);

/**
 * Whether the change may have been made all the same. Only a 4xx of Gmail's says that it was not, but
 * for a 408: a redirect or an error of its own leaves it open. So does no answer, unless the request
 * certainly was not sent.
 */
export const mayHaveChanged = (failure: Failure) =>
  failure._tag === "ServiceRefused"
    ? failure.status < 400 || failure.status >= 500 || failure.status === 408
    : !(NOT_ASKED.has(failure._tag) || wasNotSent(failure));

/** What came of one change. */
export interface Outcome<E extends { readonly _tag: string } = Failure> {
  readonly id: string;
  readonly result: "changed" | "not_changed" | "unknown";
  /** Why it is not known to have been made. */
  readonly why?: E;
}

/** Makes a change of `id`, and says what came of it. */
export const outcomeOf = <A, R>(
  id: string,
  change: Effect.Effect<A, Failure, R>
): Effect.Effect<Outcome, never, R> =>
  change.pipe(
    Effect.match({
      onFailure: (why) => ({
        id,
        result: mayHaveChanged(why) ? "unknown" : "not_changed",
        why,
      }),
      onSuccess: () => ({ id, result: "changed" }),
    })
  );

const Failed = Schema.Array(
  Schema.Struct({ failure: Schema.String, id: Schema.String })
);

/** What came of each, in an answer. */
export const Outcomes = {
  changed: Schema.Array(Schema.String).annotate({
    description: "The ids the whole change was made on.",
  }),
  not_changed: Failed.annotate({
    description:
      "The ids it was not made on, with the failure's tag: Gmail refused it, or was never asked, as for a draft (OnlyDrafts) or where connect did not take the request or found nobody at Gmail (ServiceUnavailable). Nothing changed on these.",
  }),
  unknown: Failed.annotate({
    description:
      "The ids it may have been made on, all or in part: Gmail had an error of its own, answered with a redirect, or its answer was lost. Read them, then call again or go back to before.",
  }),
};

/**
 * What came of each, as an answer has it. It fails only when every one was refused, so that nothing
 * changed: once something may have, the answer has to say what was before, which a failure cannot.
 */
export const outcomesIn = Effect.fnUntraced(function* outcomesIn<
  E extends { readonly _tag: string },
>(all: readonly Outcome<E>[]) {
  const failed = (result: Outcome["result"]) =>
    all.flatMap((each) =>
      each.result === result && each.why !== undefined
        ? [{ failure: each.why._tag, id: each.id }]
        : []
    );
  const [first] = all;
  if (
    first?.why !== undefined &&
    all.every(({ result }) => result === "not_changed")
  ) {
    return yield* Effect.fail(first.why);
  }
  return {
    changed: all.flatMap(({ id, result }) =>
      result === "changed" ? [id] : []
    ),
    not_changed: failed("not_changed"),
    unknown: failed("unknown"),
  };
});
