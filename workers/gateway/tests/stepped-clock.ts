import { Duration, Effect } from "effect";
import type { Clock } from "effect";

// A clock whose timers end where a test says. `sleeps` holds what each sleep
// adds to its time, `reads` how far the clock moves on after each look at it
// once the first sleep is over.
export const steppedClock = (sleeps: number[], reads: number[] = []) => {
  const at = { now: 0, wakes: 0 };
  const look = () => {
    const { now } = at;
    if (at.wakes > 0) {
      at.now += reads.shift() ?? 0;
    }
    return now;
  };
  const nanos = () => BigInt(at.now) * 1_000_000n;
  const clock: Clock.Clock = {
    currentTimeMillisUnsafe: look,
    currentTimeMillis: Effect.sync(look),
    currentTimeNanosUnsafe: nanos,
    currentTimeNanos: Effect.sync(nanos),
    monotonicTimeNanosUnsafe: nanos,
    monotonicTimeNanos: Effect.sync(nanos),
    sleep: (duration) =>
      Effect.sync(() => {
        at.now += Duration.toMillis(duration) + (sleeps[at.wakes] ?? 0);
        at.wakes += 1;
      }),
  };
  return { at, clock };
};
