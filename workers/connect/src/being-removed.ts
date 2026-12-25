// The accounts being removed right now. A removal may first have workers do what they owe the
// account (removal-first.ts), which takes a while and holds no lock: meanwhile every page shows the
// account as going, and it is neither removed a second time nor renamed. Kept in memory: a connect
// that stops stops the removal with it.
import { Effect, Exit } from "effect";

import type { AccountRecord } from "./accounts.ts";
import { rereadPages } from "./pages-reread.ts";

type Which = Pick<AccountRecord, "account_id" | "connected_at" | "service">;

const going = new Set<string>();

const keyOf = ({ account_id, connected_at, service }: Which): string =>
  JSON.stringify([service, account_id ?? connected_at]);

export const isBeingRemoved = (record: Which): boolean =>
  going.has(keyOf(record));

/**
 * Has the account count as being removed until this is over, however it ends, and every open page
 * told to look when that begins and when it came to nothing. `refused` instead when it is being
 * removed already: looked at and marked in one step, so of two at once one goes on.
 */
export const whileBeingRemoved =
  <E2>(record: Which, refused: Effect.Effect<never, E2>) =>
  <A, E, R>(removal: Effect.Effect<A, E, R>) =>
    Effect.acquireUseRelease(
      Effect.suspend((): Effect.Effect<unknown, E2> => {
        if (isBeingRemoved(record)) {
          return refused;
        }
        going.add(keyOf(record));
        return Effect.void;
      }),
      () => Effect.andThen(rereadPages, removal),
      (_marked, exit) =>
        Effect.suspend(() => {
          going.delete(keyOf(record));
          // An account that is gone has an event of its own; of one that stays nobody else says so.
          return Exit.isFailure(exit) ? rereadPages : Effect.void;
        })
    );
