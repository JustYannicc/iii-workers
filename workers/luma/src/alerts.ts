import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import { Effect, Layer, Predicate } from "effect";
import {
  call,
  CurrentInvocation,
  EvlogLogger,
  implement,
  neverLanded,
  observe,
  observerFilters,
} from "iii-effect";
import { notify } from "notify/contracts";

import { alertsEnabled, identity, message, qualifies } from "./alert-event.ts";
import { finish, reserve } from "./alert-state.ts";
import { alert, onChange } from "./contracts.ts";
import { stores } from "./record.ts";
import { settings } from "./settings.ts";

const observer = "luma-public-alerts";

/** A failure as the handler meets it: a tagged error, perhaps with a code, or the history's own words. */
type Failure = { readonly _tag: string; readonly code?: unknown } | string;

/** What failed, by its tag and code only: never a message, which could carry the event's text. */
const causeOf = (failure: Failure) => {
  if (Predicate.isString(failure)) {
    return failure === "alert history busy" ? "history_busy" : "unknown";
  }
  return Predicate.isString(failure.code)
    ? `${failure._tag}:${failure.code}`
    : failure._tag;
};

/** Answers that say nothing reached the person: no chat of their own, or a call notify never ran. */
const undelivered = (failure: Failure) =>
  !Predicate.isString(failure) &&
  (failure._tag === "NowhereToTell" ||
    failure._tag === "NotificationLinkRefused" ||
    neverLanded(failure, notify));

/** Nothing could be read or kept: say why by tag, and tell nobody. */
const unavailable = (failure: Failure) =>
  Effect.gen(function* stateUnavailable() {
    (yield* EvlogLogger).set({
      alerts: { outcome: "state_unavailable", failure: causeOf(failure) },
    });
    return {};
  });

const alertFilters = {
  "input.source.kind": { $eq: "calendar" },
  "input.kind": { $in: ["event.added", "event.changed"] },
};

// The SDK exposes filters here, not observer ids. Discount only our own subscription.
// A second observer counts even if it uses precisely the same filters.
export const changesObserved = Effect.gen(function* changesObserved() {
  const filters = yield* observerFilters(onChange);
  if (filters.length !== 1 || !isDeepStrictEqual(filters[0], alertFilters)) {
    return filters.length > 0;
  }
  return alertsEnabled((yield* settings.get).alerts);
});

export const observeAlerts = Layer.effectDiscard(
  observe(
    {
      function_id: onChange.id,
      capture: ["input"],
      filters: alertFilters,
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
    // Keep the chat reservation even when the device backend has its own receipt. A lost reply or a crash leaves an intent, never a retry; only
    // an answer that nothing was delivered gives the slot back.
    const outcome = yield* call(notify, {
      ...message(input),
      deliveryId: createHash("sha256")
        .update(JSON.stringify([identity(input), input.seen_at]))
        .digest("hex"),
    }).pipe(
      Effect.as("sent" as const),
      Effect.catch((error) => {
        log.set({ alerts: { failure: causeOf(error) } });
        return undelivered(error)
          ? finish(reservation.receipt, false).pipe(
              // A release that was not recorded keeps its intent: the slot stays spent a day.
              Effect.map((released) =>
                released
                  ? ("undelivered" as const)
                  : ("undelivered_unrecorded" as const)
              ),
              Effect.orElseSucceed(() => "undelivered_unrecorded" as const)
            )
          : Effect.succeed("ambiguous" as const);
      })
    );
    if (outcome === "sent") {
      // A send that worked and was not recorded stays an intent: redelivery says ambiguous.
      const recorded = yield* finish(reservation.receipt, true).pipe(
        Effect.orElseSucceed(() => false)
      );
      log.set({ alerts: { outcome: recorded ? "sent" : "sent_unrecorded" } });
      return {};
    }
    log.set({ alerts: { outcome } });
    return {};
  }).pipe(Effect.catch(unavailable))
);
