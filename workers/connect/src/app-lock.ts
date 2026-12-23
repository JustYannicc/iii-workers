// One change at a time among the accounts that sign in through one app: what was checked of them,
// such as the services one has on or whose a name is, is still so when it is written.
import { Semaphore } from "effect";
import type { Effect } from "effect";

import { appSuite } from "./apart.ts";

const locks = new Map<string, Semaphore.Semaphore>();

const lockOf = (app: string) => {
  const lock = locks.get(app) ?? Semaphore.makeUnsafe(1);
  locks.set(app, lock);
  return lock;
};

export const oneInApp =
  (suite: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Semaphore.withPermits(lockOf(appSuite(suite)), 1)(effect);
