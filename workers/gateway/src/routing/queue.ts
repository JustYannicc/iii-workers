import { Deferred, Effect } from "effect";

import { refusal } from "./types.ts";
import type { Principal, RoutingError } from "./types.ts";

interface Waiter {
  readonly eligible: () => boolean;
  readonly caller: string;
  readonly team: string;
  readonly ready: Deferred.Deferred<void>;
}

const alwaysReady = () => true;
// The pace of so many turns counts, once at least so many were seen.
const paceOf = 32;
const fewest = 8;
const ready = (queue: Waiter[]) => queue[0]?.eligible() === true;

/** How many wait in these queues, of each at most so many. */
const least = (queues: Iterable<readonly Waiter[]>, most: number) =>
  [...queues].reduce((sum, { length }) => sum + Math.min(length, most), 0);

/** One admission decision at a time, never a permit held while streaming.
 * Rotate waiting teams, then callers within each team, preserving each caller's FIFO.
 * Whoever cannot get their turn in time is refused at once instead of after the
 * whole wait. That goes by their own turn, never by how many wait in all, and by
 * the fastest turns lately, so it refuses nobody who might still have got one. */
export const fairQueue = (
  limit: number,
  waitMs: number,
  now = () => performance.now()
) => {
  const teams = new Map<string, Map<string, Waiter[]>>();
  let running: Waiter | undefined;
  let size = 0;
  const took: number[] = [];
  let began = 0;
  // The turns others and this caller's own earlier requests have before the next
  // one of this caller, if everybody who waits now stays.
  const turnsBefore = ({ caller, team }: Principal) => {
    const callers = teams.get(team);
    const own = callers?.get(caller)?.length ?? 0;
    if (!callers || own === 0) {
      return 0;
    }
    const inTeam = least(callers.values(), own);
    let before = inTeam;
    for (const [name, others] of teams) {
      if (name !== team) {
        before += Math.min(least(others.values(), limit), inTeam);
      }
    }
    return before;
  };
  const tooLate = (principal: Principal) =>
    took.length >= fewest &&
    turnsBefore(principal) * Math.min(...took) > waitMs;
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
  // Never hand the decision to a later batch still waiting for inventory.
  // Only the first request of each caller can take a turn.
  const advance = () => {
    if (running) {
      return;
    }
    const callers = [...teams.values()].find((team) =>
      [...team.values()].some(ready)
    );
    const queue = callers && [...callers.values()].find(ready);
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
      began = now();
      Deferred.doneUnsafe(next.ready, Effect.void);
    }
  };
  return <A, E, R>(
    principal: Principal,
    work: Effect.Effect<A, E, R>,
    signal?: AbortSignal,
    prepare?: { read: Effect.Effect<void, RoutingError>; ready: () => boolean }
  ) =>
    Effect.suspend(() => {
      const { caller, team } = principal;
      if (
        signal?.aborted === true ||
        size + Number(running !== undefined) > limit ||
        tooLate(principal)
      ) {
        return Effect.fail(refusal("queue_full"));
      }
      const entry: Waiter = {
        caller,
        team,
        ready: Deferred.makeUnsafe(),
        eligible: prepare?.ready ?? alwaysReady,
      };
      const aborted = Deferred.makeUnsafe<never, RoutingError>();
      let wait: Effect.Effect<void, ReturnType<typeof refusal>> = Effect.void;
      // A retry waits inside the settlement mask. Wake just the waiter,
      // leaving an admission that already owns the turn to commit or fail.
      const cancel = () => {
        // Remove it before waking the fiber. It may yield while another
        // admission hands off, costing its team a turn in the rotation.
        remove(entry);
        Deferred.doneUnsafe(aborted, Effect.fail(refusal("queue_full")));
        Deferred.doneUnsafe(entry.ready, Effect.void);
      };
      signal?.addEventListener("abort", cancel, { once: true });
      if (running || size > 0) {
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
        began = now();
      }
      // Count the place before joining the read. Only the wait for other
      // decisions spends the fair queue budget. Never interrupt a write.
      const prepared = prepare
        ? Effect.raceFirst(prepare.read, Deferred.await(aborted)).pipe(
            Effect.interruptible,
            Effect.tap(() => Effect.sync(advance))
          )
        : Effect.void;
      return prepared.pipe(
        Effect.andThen(wait),
        Effect.andThen(() =>
          signal?.aborted === true
            ? Effect.fail(refusal("queue_full"))
            : Effect.void
        ),
        Effect.andThen(work),
        Effect.ensuring(
          Effect.sync(() => {
            signal?.removeEventListener("abort", cancel);
            if (running === entry) {
              running = undefined;
              took.push(now() - began);
              took.splice(0, took.length - paceOf);
            } else {
              remove(entry);
            }
            advance();
          })
        )
      );
    });
};
