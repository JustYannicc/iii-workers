// Lost answers for `testLayer({ intercept })`: the call's work is done, now or late, and the
// caller sees `TIMEOUT`, as when the connection drops or the caller's own timeout fires first.
import { Effect } from "effect";
import { CallFailed } from "iii-effect";
import type { TestLayerOptions } from "iii-effect";

type Intercept = NonNullable<TestLayerOptions["intercept"]>;

/** What the interceptor saw: every call by function id, how many answers it dropped, and their payloads. */
export interface Seen {
  readonly calls: string[];
  lost: number;
  readonly lostPayloads: unknown[];
}

/**
 * Drops the answer to the calls of `functionId` whose turn (counting from 1) is in `turns`, after
 * they ran. `before` runs between the work and the failure: another writer, or the clock moving.
 */
export const loseAnswer = (
  functionId: string,
  turns: readonly number[] = [1],
  before: Effect.Effect<void> = Effect.void
): { readonly intercept: Intercept; readonly seen: Seen } => {
  const seen: Seen = { calls: [], lost: 0, lostPayloads: [] };
  let turn = 0;
  const intercept: Intercept = (made, proceed) => {
    seen.calls.push(made.functionId);
    if (made.functionId !== functionId) {
      return proceed;
    }
    turn += 1;
    if (!turns.includes(turn)) {
      return proceed;
    }
    return proceed.pipe(
      Effect.andThen(before),
      Effect.andThen(
        Effect.suspend(() => {
          seen.lost += 1;
          seen.lostPayloads.push(made.payload);
          return Effect.fail(
            new CallFailed({
              code: "TIMEOUT",
              functionId: made.functionId,
              message: "the answer was lost",
            })
          );
        })
      )
    );
  };
  return { intercept, seen };
};

/**
 * The first call of `functionId` answers `TIMEOUT` at once and does its work late: right after the
 * next call of `after` has run, so that call still sees the store as it was, as when a call held up
 * on the way lands after its caller gave up on it and looked.
 */
export const landLate = (
  functionId: string,
  after: string
): { readonly intercept: Intercept; readonly seen: Seen } => {
  const seen: Seen = { calls: [], lost: 0, lostPayloads: [] };
  let held = false;
  let late: Effect.Effect<unknown, CallFailed> | undefined;
  const intercept: Intercept = (made, proceed) => {
    seen.calls.push(made.functionId);
    if (made.functionId === functionId && !held) {
      held = true;
      late = proceed;
      seen.lost += 1;
      seen.lostPayloads.push(made.payload);
      return Effect.fail(
        new CallFailed({
          code: "TIMEOUT",
          functionId,
          message: "the answer was lost",
        })
      );
    }
    if (made.functionId === after && late !== undefined) {
      const landing = late;
      late = undefined;
      return Effect.tap(proceed, () => Effect.ignore(landing));
    }
    return proceed;
  };
  return { intercept, seen };
};
