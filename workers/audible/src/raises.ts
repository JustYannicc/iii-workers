// One check's raises. Each event found or still due is raised on its own: a raise that fails
// holds nothing after it, and stays due for the next check. A failure that may have landed
// (`TIMEOUT`, a lost answer) counts one try; a refusal (`FORBIDDEN`, `function_not_found`) never
// landed and counts none. After `attempts` tries the event is given up for good and said on the
// wide event as `gave_up`; every failed raise is said as `not_raised` with the engine's code.
import { Effect } from "effect";
import type { CallFailed, IIIWorker } from "iii-effect";
import { EvlogLogger, neverLanded } from "iii-effect";
import type { AnySpec } from "iii-effect/contract";

export type Counted = "arrived" | "purchases" | "sales";

/** One event a check would raise: what it is due as (`purchase/<asin>`), and the raise itself. */
export interface Raising {
  readonly key: string;
  readonly counts: Counted;
  /** The function it raises. */
  readonly event: AnySpec;
  readonly send: Effect.Effect<void, CallFailed, IIIWorker>;
}

/** Tries so far of each event still due, by its key. */
export type Due = Readonly<Record<string, number>>;

export interface Raised {
  readonly raised: Record<Counted, number>;
  /** What is still due after this check, with its tries. */
  readonly due: Record<string, number>;
  readonly gaveUp: string[];
}

/** Raise each, in order, once; count what went out and what stays due. */
export const raiseEach = (
  raisings: readonly Raising[],
  before: Due,
  attempts: number
) =>
  Effect.gen(function* raiseAll() {
    const log = yield* EvlogLogger;
    const outcome: Raised = {
      due: {},
      gaveUp: [],
      raised: { arrived: 0, purchases: 0, sales: 0 },
    };
    const notRaised: Record<string, string> = {};
    for (const { counts, event, key, send } of raisings) {
      const tries = before[key] ?? 0;
      if (tries >= attempts) {
        // The bound was lowered below what it already had: given up without another try.
        outcome.gaveUp.push(key);
        continue;
      }
      const failed = yield* send.pipe(
        Effect.as(undefined),
        Effect.catchTag("CallFailed", (failure) => Effect.succeed(failure))
      );
      if (failed === undefined) {
        outcome.raised[counts] += 1;
        continue;
      }
      notRaised[key] = failed.code;
      const now = neverLanded(failed, event) ? tries : tries + 1;
      if (now >= attempts) {
        outcome.gaveUp.push(key);
      } else {
        outcome.due[key] = now;
      }
    }
    if (Object.keys(notRaised).length > 0) {
      log.set({ not_raised: notRaised });
    }
    if (outcome.gaveUp.length > 0) {
      log.set({ gave_up: outcome.gaveUp });
      yield* Effect.logWarning(
        `gave up on ${outcome.gaveUp.join(", ")} after ${attempts} tries that may have landed`
      );
    }
    return outcome;
  });
