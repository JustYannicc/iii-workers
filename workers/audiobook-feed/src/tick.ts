// When the sync runs: every five minutes the engine's schedule asks whether one is due.
import { Clock, Effect, Result } from "effect";
import { call, saidOnce } from "iii-effect";
import { cronForInterval, schedule } from "iii-effect-adapters/schedule";

import { sync } from "./contracts.ts";
import { settings } from "./settings.ts";
import { entries } from "./store.ts";

let lastSync = 0;

/**
 * Every five minutes: a sync when one is due (checkEveryMinutes), or sooner while a copy is under
 * way, so a finished copy reaches the feeds within minutes. One that could not begin, since the
 * audible worker or connect did not answer, does not count: the next tick tries again.
 */
export const tick = schedule(
  {
    cron: Result.getOrThrow(cronForInterval("5 minutes")),
    description:
      "Runs audiobook-feed::sync when it is due, or while a copy is under way.",
    id: "audiobook-feed::tick",
  },
  () =>
    Effect.gen(function* ticking() {
      const { checkEveryMinutes } = yield* settings.get;
      const copying = (yield* entries).some(
        (each) => each.status === "copying"
      );
      const now = yield* Clock.currentTimeMillis;
      if (!copying && now - lastSync < checkEveryMinutes * 60_000) {
        return;
      }
      const before = lastSync;
      lastSync = now;
      yield* call(sync, {}).pipe(
        Effect.tapError(({ _tag }) =>
          Effect.sync(() => {
            if (_tag === "CallFailed" || _tag === "ServiceUnavailable") {
              lastSync = before;
            }
          })
        ),
        saidOnce("audiobook-feed::sync"),
        Effect.asVoid
      );
    })
);
