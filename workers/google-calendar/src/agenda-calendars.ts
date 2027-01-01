// Only automatic discovery through Google's tools shares a limit. Each
// calendar costs at least one more request against the daily allowance.
import { byRoute } from "connect/tools";
import { Effect, Latch } from "effect";

import { listed } from "./listed.ts";
import { calendarsByTools } from "./tool-calendars.ts";
import { checkCalendars, toolRange, unsupported } from "./tools.ts";
import type { Window } from "./tools.ts";

const AUTOMATIC_CALENDARS = 25;

/** One allowance per agenda. everyAccount starts its callbacks in account
 * order, but connect can answer their route lookups in any order. */
export const agendaCalendars = (
  ids: readonly string[] | undefined,
  window: Window,
  needsBound: boolean
) => {
  const deciding = new Set<Latch.Latch>();
  let remaining = AUTOMATIC_CALENDARS;
  return (account: string | undefined) => {
    // Take the snapshot before asking connect. A later account never holds
    // up an earlier one, even when only one or two accounts can run at once.
    const earlier = [...deciding];
    const done = Latch.makeUnsafe();
    if (ids === undefined) {
      deciding.add(done);
    }
    const settle = Effect.sync(() => {
      deciding.delete(done);
    }).pipe(Effect.andThen(done.open), Effect.asVoid);

    const choose = byRoute({
      api: () =>
        Effect.gen(function* shown() {
          yield* settle;
          const selected =
            ids ??
            (yield* listed(account, false)).entries
              .filter(
                (entry) => entry.selected === true && entry.hidden !== true
              )
              .map((entry) => entry.id);
          return {
            automatic: false,
            entries: selected.map((id) => ({ id })),
            truncated: false,
          };
        }),
      tools: () =>
        Effect.gen(function* byTools() {
          if (needsBound) {
            return yield* unsupported(
              "Give from or to for an agenda other than the default seven days on Google’s tools."
            );
          }
          yield* toolRange(window);
          if (ids !== undefined) {
            yield* checkCalendars(ids);
            return {
              automatic: false,
              entries: ids.map((id) => ({ id })),
              truncated: false,
            };
          }
          for (const prior of earlier) {
            yield* prior.await;
          }
          const calendars = yield* calendarsByTools(account, {
            most: remaining,
          });
          remaining -= calendars.entries.length;
          yield* settle;
          return { automatic: true, ...calendars };
        }),
    });
    return { choose, settle };
  };
};
