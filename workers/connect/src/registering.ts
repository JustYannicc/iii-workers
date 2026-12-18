// Registrations and removals of service descriptions, one at a time. A registration reads the
// suite it joins and may forget members of it, which another registration may be writing at that
// moment; a service can also move from one suite to another, so a lock per suite would not keep
// the two apart. The engine runs one connect, so one lock in its process is enough; registrations
// come when workers start, rarely enough that waiting costs nothing.
import type { Effect } from "effect";
import { Semaphore } from "effect";

const lock = Semaphore.makeUnsafe(1);

/** Run a change of the registered descriptions while no other runs. */
export const registering = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Semaphore.withPermits(lock, 1));
