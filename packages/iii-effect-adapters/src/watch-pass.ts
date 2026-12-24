// How the watches of one contract are gone through: one pass at a time, one look per thing at a
// time, and the clock behind it.
import { Duration, Effect, Semaphore } from "effect";
import { EvlogLogger, sayOnChange } from "iii-effect";

import type { LookReport } from "./watch-contract.ts";

/** How often the watches are gone through: what an expiry or a returned observer waits at most. */
export const TICK = Duration.seconds(15);

/** What settling one watch came to. */
export type Outcome = "ended" | "failed" | "nothing" | "told";

/** What a pass did, by watch, after looking at `looked` things. */
export const reportOf = (
  looked: number,
  outcomes: readonly { readonly of: string; readonly outcome: Outcome }[]
): LookReport => {
  const only = (wanted: Outcome) =>
    outcomes.flatMap(({ of, outcome }) => (outcome === wanted ? [of] : []));
  return {
    ended: only("ended"),
    failed: only("failed"),
    looked,
    told: only("told"),
  };
};

/** One pass at a time in this process: one that takes long is not overtaken by the next tick. */
export const onePass = <E, R>(pass: Effect.Effect<LookReport, E, R>) => {
  const passing = Semaphore.makeUnsafe(1);
  return Effect.gen(function* passAlone() {
    const ran = yield* Semaphore.withPermitsIfAvailable(passing, 1)(pass);
    const report: LookReport =
      ran._tag === "Some"
        ? ran.value
        : { ended: [], failed: [], looked: 0, told: [] };
    (yield* EvlogLogger).set({
      watch: {
        ended: report.ended.length,
        failed: report.failed.length,
        looked: report.looked,
        skipped: ran._tag === "None",
        told: report.told.length,
      },
    });
    return report;
  });
};

/** Runs what is given for a key after what runs for the same key already, in this process. */
export const turns = () => {
  const running = new Map<
    string,
    { readonly lock: Semaphore.Semaphore; users: number }
  >();
  return <A, E, R>(key: string, effect: Effect.Effect<A, E, R>) =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        const turn = running.get(key) ?? {
          lock: Semaphore.makeUnsafe(1),
          users: 0,
        };
        turn.users += 1;
        running.set(key, turn);
        return turn;
      }),
      (turn) => Semaphore.withPermit(turn.lock, effect),
      (turn) =>
        Effect.sync(() => {
          turn.users -= 1;
          if (turn.users === 0) {
            running.delete(key);
          }
        })
    );
};

/** Runs `tick` on the clock for good; `tick` answers what is wrong, and that is said once. */
export const ticking = <E, R>(
  prefix: string,
  tick: Effect.Effect<string | undefined, E, R>
) =>
  Effect.sleep(TICK).pipe(
    Effect.andThen(tick),
    Effect.catchCause((cause) => Effect.succeed(String(cause))),
    Effect.flatMap((wrong) => sayOnChange(`${prefix}: watches`, wrong)),
    Effect.forever
  );
