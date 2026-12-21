import { Deferred, Effect } from "effect";

import { refusal } from "./types.ts";
import type { Principal } from "./types.ts";

interface Waiter {
  readonly caller: string;
  readonly team: string;
  readonly ready: Deferred.Deferred<void>;
}

/** One admission decision at a time, never a permit held while streaming.
 * Rotate waiting teams, then callers within each team, preserving each caller's FIFO. */
export const fairQueue = (limit: number, waitMs: number) => {
  const teams = new Map<string, Map<string, Waiter[]>>();
  let running: Waiter | undefined;
  let size = 0;
  const remove = (entry: Waiter) => {
    const callers = teams.get(entry.team);
    const queue = callers?.get(entry.caller);
    if (!(callers && queue)) {
      return;
    }
    const index = queue.indexOf(entry);
    if (index === -1) {
      return;
    }
    queue.splice(index, 1);
    size -= 1;
    if (!queue.length) {
      callers.delete(entry.caller);
    }
    if (!callers.size) {
      teams.delete(entry.team);
    }
  };
  const release = (entry: Waiter) => {
    if (running !== entry) {
      remove(entry);
      return;
    }
    running = undefined;
    const callers = teams.values().next().value;
    const queue = callers?.values().next().value;
    const next = queue?.[0];
    if (next && callers) {
      remove(next);
      if (queue.length) {
        callers.delete(next.caller);
        callers.set(next.caller, queue);
      }
      if (callers.size) {
        teams.delete(next.team);
        teams.set(next.team, callers);
      }
      running = next;
      Deferred.doneUnsafe(next.ready, Effect.void);
    }
  };
  return <A, E, R>(
    { caller, team }: Principal,
    work: Effect.Effect<A, E, R>,
    signal?: AbortSignal
  ) =>
    Effect.suspend(() => {
      if (signal?.aborted === true || (running && size >= limit)) {
        return Effect.fail(refusal("queue_full"));
      }
      const entry: Waiter = { caller, team, ready: Deferred.makeUnsafe() };
      let wait: Effect.Effect<void, ReturnType<typeof refusal>> = Effect.void;
      // A retry waits inside the settlement mask. Wake just the waiter,
      // leaving an admission that already owns the turn to commit or fail.
      const cancel = () => {
        // Remove it before waking the fiber. It may yield while another
        // admission hands off, costing its team a turn in the rotation.
        remove(entry);
        Deferred.doneUnsafe(entry.ready, Effect.void);
      };
      if (running) {
        signal?.addEventListener("abort", cancel, { once: true });
        const callers = teams.get(team) ?? new Map<string, Waiter[]>();
        const queue = callers.get(caller) ?? [];
        queue.push(entry);
        callers.set(caller, queue);
        teams.set(team, callers);
        size += 1;
        wait = Deferred.await(entry.ready).pipe(
          Effect.timeoutOrElse({
            duration: waitMs,
            orElse: () => Effect.fail(refusal("queue_full")),
          })
        );
      } else {
        running = entry;
      }
      return wait.pipe(
        Effect.andThen(() =>
          signal?.aborted === true
            ? Effect.fail(refusal("queue_full"))
            : Effect.void
        ),
        Effect.andThen(work),
        Effect.ensuring(
          Effect.sync(() => {
            signal?.removeEventListener("abort", cancel);
            release(entry);
          })
        )
      );
    });
};
