// A person who has iii open sees what waits there, and may be done with it before a phone rings. So the
// first message about something waits a little, and goes out only if that still waits by then.
import { Clock, Context, Effect, FiberMap, FiberSet, Layer } from "effect";
import type { IIIWorker } from "iii-effect";

import { settings } from "./settings.ts";

/** What has less time than this left after the wait is told of at once. */
const RUNS_OUT_MS = 300_000;

/** How long a look that is under way may go on once the worker stops, after the calls had their time. */
const STOPS_WITHIN = "2 seconds";

/** What a sweep needs from outside itself. */
export type SweepServices = Effect.Services<typeof settings.get> | IIIWorker;

/**
 * What the worker remembers from one sweep to the next. A restart loses it: the minute's sweep then finds
 * what waits, and a wait starts anew at most once.
 */
export class Patience extends Context.Service<
  Patience,
  {
    /** Since when each conversation has had something to do that nobody was told of, whatever its words. */
    readonly chats: Map<string, number>;
    /** Looks at all that waits at that time, once however often it is asked for. */
    readonly lookAt: (at: number) => Effect.Effect<void>;
  }
>()("inbox/Patience") {}

/** `look` tells of all that waits. */
export const patience = (
  look: Effect.Effect<void, never, Patience | SweepServices>
) =>
  Layer.effect(Patience)(
    Effect.gen(function* keepPatience() {
      const looks = yield* FiberSet.make();
      const runLook = yield* FiberSet.runtime(looks)<SweepServices>();
      // As a call that is under way: a stop in the middle of a message would leave it neither sent nor due.
      yield* Effect.addFinalizer(() =>
        FiberSet.awaitEmpty(looks).pipe(Effect.timeoutOption(STOPS_WITHIN))
      );
      const waits = yield* FiberMap.make<number>();
      const runWait = yield* FiberMap.runtime(waits)();
      const kept: Patience["Service"] = {
        chats: new Map<string, number>(),
        lookAt: (at) =>
          Effect.gen(function* lookLater() {
            const now = yield* Clock.currentTimeMillis;
            // The look is no part of the wait, so that it can ask for this time again if it came early.
            const begin = Effect.sync(() => {
              runLook(
                Effect.yieldNow.pipe(
                  Effect.andThen(look),
                  Effect.provideService(Patience, kept)
                )
              );
            });
            runWait(at, begin.pipe(Effect.delay(Math.max(at - now, 1))), {
              onlyIfMissing: true,
            });
          }),
      };
      return kept;
    })
  );

/** Whether something nobody was told of has waited long enough. If not, all is looked at again once it has. */
export const isPatienceOver = ({
  expiresAt,
  raisedAt,
}: {
  readonly expiresAt?: number | undefined;
  readonly raisedAt: number;
}) =>
  Effect.gen(function* waitedEnough() {
    const { waitSeconds } = yield* settings.get;
    const now = yield* Clock.currentTimeMillis;
    // Whole seconds, so that what comes in one go is one look.
    const due = Math.ceil(raisedAt / 1000 + waitSeconds) * 1000;
    const runsOut = expiresAt !== undefined && expiresAt < due + RUNS_OUT_MS;
    // A time that has yet to come is another clock's, and says nothing about how long it waited.
    if (waitSeconds === 0 || runsOut || now >= due || now < raisedAt) {
      return true;
    }
    const { lookAt } = yield* Patience;
    yield* lookAt(due);
    return false;
  });
