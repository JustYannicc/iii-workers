import { Semaphore } from "effect";

/** One lock per account around a session's read and write: one worker serves an engine's sessions. */
const locks = new Map<string, Semaphore.Semaphore>();
const saving = (key: string): Semaphore.Semaphore => {
  const held = locks.get(key) ?? Semaphore.makeUnsafe(1);
  locks.set(key, held);
  return held;
};

export const withSessionLock = (site: string, account: string) =>
  Semaphore.withPermit(saving(`${site}/${account}`));
