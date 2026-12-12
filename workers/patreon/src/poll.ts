// The poll: when to look at the memberships. The look itself is follow.ts.
import { Cause, Clock, Duration, Effect, Exit, Layer, Schedule } from "effect";
import { call } from "iii-effect";

import { checkMemberships } from "./events.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";

/**
 * Looks every poll_minutes for as long as the worker runs. It waits for the stored settings, then
 * ticks every minute and looks when poll_minutes have passed since the last look, so a change of
 * poll_minutes, or a 0 that turns it off, takes effect within a minute. Without a connected
 * Patreon account it does not look.
 */
export const polling = Layer.effectDiscard(
  Effect.forkScoped(
    Effect.gen(function* poll() {
      let last = Number.NEGATIVE_INFINITY;
      yield* Effect.gen(function* tick() {
        const { account, poll_minutes } = yield* settings.get;
        const now = yield* Clock.currentTimeMillis;
        const due =
          (yield* settings.loaded) &&
          poll_minutes > 0 &&
          now - last >= poll_minutes * 60_000;
        if (due) {
          // Any failure, a defect included (connect not knowing the service yet), is no account.
          const connected = yield* service
            .find(account === "" ? undefined : account)
            .pipe(Effect.exit);
          if (Exit.isSuccess(connected)) {
            last = now;
            yield* call(checkMemberships, {}).pipe(
              Effect.catch(({ message }) =>
                Effect.logWarning(
                  `the Patreon memberships could not be checked: ${message}`
                )
              )
            );
          }
        }
        yield* Effect.sleep(Duration.minutes(1));
      }).pipe(
        // Whatever goes wrong in one tick is logged; the poll goes on.
        Effect.catchCause((cause) =>
          Effect.andThen(
            Effect.logWarning(
              `a look at the Patreon memberships broke: ${Cause.pretty(cause)}`
            ),
            Effect.sleep(Duration.minutes(1))
          )
        ),
        Effect.repeat(Schedule.forever)
      );
    })
  )
);
