// A person's pace, held by the worker whatever calls it: never two requests to ASVZ within a second
// of each other, and one at a time for each member and for the public timetable, the next a second
// after the last has ended. Every request this worker makes takes a turn here, so a watcher, an
// agent and an automation calling at once still add up to one a second, and a member's slow
// request holds up that member alone.
import { Clock, Context, Effect, Layer, Semaphore } from "effect";

/** At most one request to ASVZ a second. A constant: no setting or caller can lower it. */
export const GAP_MS = 1000;

/** Whose turn it is: a member's account (null for the default one), or anyone's. */
export type Lane = "public" | { readonly account: string | null };

export interface PaceShape {
  /** Waits until a request of `lane` may go, then holds the lane while `request` runs. */
  readonly turn: <A, E, R>(
    lane: Lane,
    request: Effect.Effect<A, E, R>
  ) => Effect.Effect<A, E, R>;
}

export class Pace extends Context.Service<Pace, PaceShape>()("asvz/Pace") {}

/** One request at a time, and when the last of them was sent or had ended. */
interface Queue {
  last: number;
  readonly one: Semaphore.Semaphore;
}

const makeQueue = (): Queue => ({
  last: Number.NEGATIVE_INFINITY,
  one: Semaphore.makeUnsafe(1),
});

const gapAfter = (queue: Queue, gapMs: number) =>
  Effect.gen(function* waiting() {
    const wait = queue.last + gapMs - (yield* Clock.currentTimeMillis);
    if (wait > 0) {
      yield* Effect.sleep(wait);
    }
  });

const mark = (queue: Queue) =>
  Effect.gen(function* marking() {
    queue.last = yield* Clock.currentTimeMillis;
  });

/** The pace; tests pass a shorter gap so they need not wait seconds. */
export const paceLayer = (gapMs: number = GAP_MS) =>
  Layer.sync(Pace, () => {
    const everyone = makeQueue();
    const lanes = new Map<string, Queue>();
    const queueOf = (lane: Lane) => {
      const key = JSON.stringify(lane);
      const queue = lanes.get(key) ?? makeQueue();
      lanes.set(key, queue);
      return queue;
    };
    const mayGo = gapAfter(everyone, gapMs).pipe(
      Effect.andThen(mark(everyone)),
      Semaphore.withPermits(everyone.one, 1)
    );
    return {
      turn: (lane, request) => {
        const own = queueOf(lane);
        return Effect.gen(function* taking() {
          yield* gapAfter(own, gapMs);
          yield* mayGo;
          // A request that took long, or timed out, is not followed at once.
          return yield* request.pipe(Effect.ensuring(mark(own)));
        }).pipe(Semaphore.withPermits(own.one, 1));
      },
    };
  });
