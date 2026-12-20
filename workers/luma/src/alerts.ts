import { Effect, Layer, Predicate } from "effect";
import {
  call,
  CurrentInvocation,
  EvlogLogger,
  implement,
  observe,
} from "iii-effect";
import { notify } from "notify/contracts";

import { message, qualifies } from "./alert-event.ts";
import { finish, reserve } from "./alert-state.ts";
import { alert, onChange } from "./contracts.ts";
import { stores } from "./record.ts";
import { settings } from "./settings.ts";

const observer = "luma-public-alerts";

export const observeAlerts = Layer.effectDiscard(
  observe(
    {
      function_id: onChange.id,
      capture: ["input"],
      filters: {
        "input.source.kind": { $eq: "calendar" },
        "input.kind": { $in: ["event.added", "event.changed"] },
      },
    },
    alert,
    {
      id: observer,
    }
  )
);

export const alertLive = implement(alert, ({ input }) =>
  Effect.gen(function* alertPerson() {
    const initial = (yield* settings.get).alerts;
    if (
      (yield* CurrentInvocation)?.observer !== observer ||
      !qualifies(input, initial)
    ) {
      return {};
    }
    const log = yield* EvlogLogger;
    log.set({ alerts: { interests: initial.interests.length } });
    const watches = yield* (yield* stores).watchList.get;
    if (
      !watches.some(
        (watch) => watch.id === input.source.id && watch.kind === "calendar"
      )
    ) {
      log.set({ alerts: { outcome: "unwatched" } });
      return {};
    }
    const reservation = yield* reserve(input, initial.mostPerDay);
    if (Predicate.isString(reservation)) {
      log.set({
        alerts: {
          outcome: reservation,
          dropped: reservation === "capped" || reservation === "full" ? 1 : 0,
        },
      });
      return {};
    }

    // Recheck after the last state call. Only this branch knows the attempt never started.
    const current = (yield* settings.get).alerts;
    if (!qualifies(input, current) || reservation.count > current.mostPerDay) {
      yield* finish(reservation.receipt, false);
      log.set({ alerts: { outcome: "settings_changed", dropped: 1 } });
      return {};
    }
    // notify has no idempotency key. A lost reply or a crash leaves an intent, never a retry.
    const sent = yield* call(notify, message(input)).pipe(
      Effect.andThen(() => finish(reservation.receipt, true)),
      Effect.orElseSucceed(() => false)
    );
    log.set({ alerts: { outcome: sent ? "sent" : "ambiguous" } });
    return {};
  }).pipe(
    Effect.catch(() =>
      Effect.gen(function* unavailable() {
        (yield* EvlogLogger).set({ alerts: { outcome: "state_unavailable" } });
        return {};
      })
    )
  )
);
