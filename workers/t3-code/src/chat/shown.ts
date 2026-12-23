// Which of T3's threads stand among iii's chats. The console lists 200 chats, so hundreds of old
// threads would push iii's own out of it.
import { isListed } from "../t3/list.ts";
import type { T3List } from "../t3/list.ts";
import type { Thread } from "../t3/wire.ts";

const DAY = 86_400_000;
/** Every thread at work is shown, up to a number no person reaches. */
const MOST_AT_WORK = 100;

const time = (at: string | null | undefined) =>
  at === null || at === undefined ? 0 : Date.parse(at);

/** When somebody last did something with it: opening it in T3 counts. */
const lastUsed = (thread: Thread) =>
  Math.max(time(thread.updatedAt), time(thread.lastVisitedAt));

/** A thread put aside in T3 is shown again once it is opened there. */
const isPutAside = (thread: Thread) =>
  thread.settledOverride === "settled" &&
  time(thread.lastVisitedAt) <= time(thread.settledAt);

/** The threads to show at `now`, the last used first. */
export const threadsToShow = (
  list: T3List,
  limits: { readonly shown_days: number; readonly shown_threads: number },
  now: number
): readonly Thread[] => {
  const all = [...list.threads.values()].filter(isListed);
  const working = all
    .filter(({ activeRunId }) => activeRunId !== null)
    .toSorted((one, other) => lastUsed(other) - lastUsed(one))
    .slice(0, MOST_AT_WORK);
  const recent = all.filter(
    (thread) =>
      thread.activeRunId === null &&
      !isPutAside(thread) &&
      now - lastUsed(thread) < limits.shown_days * DAY
  );
  const room = Math.max(0, limits.shown_threads - working.length);
  return [
    ...working,
    ...recent
      .toSorted((one, other) => lastUsed(other) - lastUsed(one))
      .slice(0, room),
  ];
};
