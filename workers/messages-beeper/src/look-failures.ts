// What the timer says about the looks it runs: a look that fails is reported once, when its
// failure is new or differs from the last one, and the first look that works after a failure is
// reported once too. A failure repeating every few seconds is never swallowed and never floods.
import { Effect, Ref } from "effect";

/** A look's failure as the timer reports it: its tag and what it says. */
export interface LookFailure {
  readonly _tag: string;
  readonly message: string;
}

/** The last failure the timer reported, or none since the last look that worked. */
export type LastFailure = Ref.Ref<string | undefined>;

export const lastFailure = (): Effect.Effect<LastFailure> =>
  Ref.make<string | undefined>(undefined);

/** Says what changed since the look before: a new failure, a different one, or the end of one. */
export const reportLook = (
  last: LastFailure,
  failure: LookFailure | undefined
): Effect.Effect<void> =>
  Effect.gen(function* reporting() {
    const now =
      failure === undefined ? undefined : `${failure._tag}: ${failure.message}`;
    const before = yield* Ref.getAndSet(last, now);
    if (now === before) {
      return;
    }
    if (now === undefined) {
      yield* Effect.logInfo("messages-beeper looks work again", {
        was: before,
      });
      return;
    }
    yield* Effect.logWarning("messages-beeper look failed", { failure: now });
  });
