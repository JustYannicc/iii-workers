// The first check of an account just connected, as soon as it is: whichever way it was connected,
// it is announced (accounts.ts), and from there its name waits here for the one consumer
// (check-recovery.ts), so nobody waits for a round to learn whether it works.
import { Effect, Queue } from "effect";

/** An account by its suite and its name. */
export interface Named {
  readonly account: string;
  readonly service: string;
}

// One process runs one connect. A name dropped when more wait than this is found by the next round,
// which looks every minute for accounts nothing has proved yet.
const waiting = Effect.runSync(Queue.dropping<Named>(256));

/** Asks for an account's first check. It never waits and never fails. */
export const checkSoon = ({ account, service }: Named) =>
  Queue.offer(waiting, { account, service }).pipe(Effect.asVoid);

/** The next account to check, once there is one. */
export const nextFirstCheck = Queue.take(waiting);
