// The schedule behind the events: every five minutes it decides whether a look is due, lets one
// copy claim it, and looks at each watched account (watch.ts); and the two events, raised by
// calling them.
import { Clock, Effect, Result } from "effect";
import { call, EvlogLogger, implement } from "iii-effect";
import { cronForInterval, schedule } from "iii-effect-adapters/schedule";
import { stateGet, stateSwap } from "iii-effect/state";

import { WATCH_SCOPE } from "./cursor.ts";
import { onLive, onUpload } from "./events.contracts.ts";
import { settings } from "./settings.ts";
import { checkAccount, lookKey } from "./watch.ts";

/**
 * The schedule fires every five minutes; a look runs when `check_every_minutes` has passed since
 * the last one, which one copy claims by compare-and-set, so the interval is a setting that
 * changes without a restart and two copies do not both look.
 */
export const watch = schedule(
  {
    cron: Result.getOrThrow(cronForInterval("5 minutes")),
    description:
      "Looks at the watched accounts' subscribed channels for new uploads and live streams, and raises youtube::on-upload and youtube::on-live.",
    id: "youtube::watch",
  },
  ({ manual }) =>
    Effect.gen(function* tick() {
      const log = yield* EvlogLogger;
      const { check_every_minutes, watch_accounts } = yield* settings.get;
      if (check_every_minutes === 0 && !manual) {
        log.set({ youtube: { skipped: "off" } });
        return;
      }
      const last: unknown = yield* call(stateGet, {
        key: "looked",
        scope: WATCH_SCOPE,
      });
      const lastAt = typeof last === "string" ? Date.parse(last) : 0;
      const nowMs = yield* Clock.currentTimeMillis;
      if (!manual && nowMs - lastAt < check_every_minutes * 60_000 - 30_000) {
        log.set({ youtube: { skipped: "not due" } });
        return;
      }
      const { swapped } = yield* call(stateSwap, {
        ...(last === null || last === undefined ? {} : { expected: last }),
        key: "looked",
        scope: WATCH_SCOPE,
        value: new Date(nowMs).toISOString(),
      });
      if (!swapped) {
        log.set({ youtube: { skipped: "another copy looks" } });
        return;
      }
      const names = watch_accounts.length === 0 ? [""] : watch_accounts;
      // One account failing (signed out, the budget spent) is told on the wide event; the others
      // are still looked at.
      yield* Effect.forEach(
        names,
        (name) =>
          checkAccount(name).pipe(
            Effect.catch((error) =>
              Effect.sync(() => {
                // The failure's tag is its code: CursorNotRecorded when the records will not move.
                log.set({
                  youtube: {
                    looks: {
                      [lookKey(name)]: {
                        failed: { code: error._tag, message: error.message },
                      },
                    },
                  },
                });
              })
            )
          ),
        { discard: true }
      );
    })
);

// The events are raised by calling them: these are what an observer is handed.
export const onUploadLive = implement(onUpload, (event) =>
  Effect.succeed(event)
);
export const onLiveLive = implement(onLive, (event) => Effect.succeed(event));
