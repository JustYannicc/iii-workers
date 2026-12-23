// "Not yet": a function that spends, sends, acts in the world or deletes for good, but whose route
// is not built, says so in its contract (`refuses: "…"`) and answers its refusal before anything
// else, asking nobody and reaching nothing. `refusing` is the one handler `pnpm check:worker`
// accepts for it, so the refusal cannot grow a call, a request or an approval that would never run.
// It marks the handler it builds, and iii-effect's `implement` and `serve` refuse any other for
// such a contract.
import { Effect } from "effect";
import type { FieldContext } from "evlog";
import { EvlogLogger } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { markRefusing } from "iii-effect/refusing-mark";

/** The failures a function that cannot act yet answers: why, and the route it waits for. */
export const REFUSALS = [
  "NotOffered",
  "NotPossible",
  "NeedsAnotherRoute",
] as const;

/** A failure saying the function cannot act yet: `NotOffered`, `NotPossible` or `NeedsAnotherRoute`. */
export interface Refusal {
  readonly _tag: (typeof REFUSALS)[number];
}

const refusalTags: ReadonlySet<string> = new Set(REFUSALS);

/** The worker's own fields for a refused call's wide event, such as the account it was for. */
export type RefusalNote<I, R> = (
  input: I
) => Effect.Effect<FieldContext, never, R>;

/**
 * The handler of a contract marked `refuses`: it puts why on the wide event (`refused`, the
 * contract's reason) and fails with `refusal(input)`. `refusal` is pure: it builds the failure from
 * the input and does nothing else. The failure is one of the contract's own and a refusal
 * (`NotOffered`, `NotPossible`, `NeedsAnotherRoute`), never `NeedsPersonApproval`. `note`, when
 * given, adds the worker's own fields to the wide event first; it may read (a setting) and reaches
 * nothing. Throws when the contract does not say `refuses`.
 */
export const refusing = <I, O, E, R = never>(
  spec: FunctionSpec<I, O, E>,
  refusal: (input: I) => E & Refusal,
  note?: RefusalNote<I, R>
): ((input: I) => Effect.Effect<O, E, EvlogLogger | R>) => {
  const why = spec.refuses;
  if (why === undefined) {
    throw new Error(
      `${spec.id}: refusing is for a contract that says why it refuses (refuses: "…")`
    );
  }
  // Marked for this contract: `implement` takes no other handler for a contract that says refuses.
  return markRefusing(spec, (input: I) =>
    Effect.gen(function* refused() {
      const log = yield* EvlogLogger;
      if (note !== undefined) {
        log.set(yield* note(input));
      }
      log.set({ refused: why });
      const failure = refusal(input);
      // The type holds this; a failure that is no refusal at run time (built from JavaScript, or
      // its tag changed) is a defect, never an answer.
      if (!refusalTags.has(failure._tag)) {
        return yield* Effect.die(
          new Error(
            `${spec.id}: refusing answers NotOffered, NotPossible or NeedsAnotherRoute, not ${failure._tag}`
          )
        );
      }
      return yield* Effect.fail(failure);
    })
  );
};
