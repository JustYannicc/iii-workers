// The catch-up a job owes in "skip" mode: a missed fire claimed while a run held the gate, run
// once that run ends. Only one is ever owed, so a long run is followed by one catch-up, not one
// per check made meanwhile.
import { Effect, Option, Ref, Semaphore } from "effect";

interface Owed {
  /** The latest missed fire claimed and not yet run. */
  readonly at: Date;
  /** The invocation waiting to run it. */
  readonly waiter: object;
}

/** One job's owed catch-up, behind its run gate `running`. */
export const makeOwed = (running: Semaphore.Semaphore) =>
  Effect.gen(function* owedCatchUp() {
    const owed = yield* Ref.make(Option.none<Owed>());
    return {
      /**
       * Runs `run` for the missed fire `latest` after any run in progress, or leaves it to the
       * invocation already waiting to, moved forward to `latest` if that is later. Answers the
       * fire it ran, if it ran one.
       */
      owe: <E, R>(latest: Date, run: (at: Date) => Effect.Effect<void, E, R>) =>
        // Recording the waiter and arming its cleanup are one step: a waiter interrupted between
        // them would stay recorded, and every later claim would leave its fire to it.
        Effect.uninterruptibleMask((restore) =>
          Effect.gen(function* oweCatchUp() {
            const mine = {};
            const waiter = yield* Ref.modify(owed, (current) => {
              if (Option.isNone(current)) {
                return [mine, Option.some({ at: latest, waiter: mine })];
              }
              const { at, waiter: other } = current.value;
              return [
                other,
                Option.some({ at: at > latest ? at : latest, waiter: other }),
              ];
            });
            if (waiter !== mine) {
              return Option.none<Date>();
            }
            const runOwed = Effect.gen(function* runOwed() {
              const due = yield* Ref.getAndSet(owed, Option.none());
              if (Option.isNone(due)) {
                return Option.none<Date>();
              }
              yield* run(due.value.at);
              return Option.some(due.value.at);
            });
            return yield* restore(
              runOwed.pipe(Semaphore.withPermits(running, 1))
            ).pipe(
              // Interrupted (the worker shutting down) before it ran: the claimed fire is lost,
              // as one whose run is cut short is, and a later claim must find no waiter.
              Effect.onInterrupt(() =>
                Ref.update(owed, (current) =>
                  Option.isSome(current) && current.value.waiter === mine
                    ? Option.none()
                    : current
                )
              )
            );
          })
        ),
      /** The fire owed now, if any; for tests. */
      pending: Ref.get(owed).pipe(Effect.map(Option.map(({ at }) => at))),
    };
  });
