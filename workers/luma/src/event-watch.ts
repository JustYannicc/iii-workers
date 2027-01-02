import { createHmac, randomBytes } from "node:crypto";

import { Clock, Duration, Effect, Option, Schema } from "effect";
import type { Layer } from "effect";
import { KeyValueStore } from "effect/persistence";
import type { EvlogLogger, IIIWorker } from "iii-effect";
import { withLock } from "iii-effect-adapters/lock";
import { quotaPerAccount, watching } from "iii-effect-adapters/watch";
import type { LookFailure, Seen } from "iii-effect-adapters/watch";
import { forgetsRemoved, ownerOf } from "removed-accounts";

import { registrationChanges, rescheduled, seenOfEvent } from "./changes.ts";
import { Instant, onAccountRemoved } from "./contracts.ts";
import { eventWatch } from "./contracts/event-watch.ts";
import type { EventState, WatchedEvent } from "./contracts/event-watch.ts";
import { readEvent } from "./host.ts";
import { SCOPE } from "./record.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";

/** What a look and naming its account need between them. */
type Needs =
  | EvlogLogger
  | IIIWorker
  | KeyValueStore.KeyValueStore
  | Layer.Success<typeof settings.layer>;

const PLACE_KEY = "place-key";

/** The worker's own random key, made once. It never leaves the worker. */
const placeKey = Effect.gen(function* keyOfPlaces() {
  const kv = yield* KeyValueStore.KeyValueStore;
  const keys = KeyValueStore.toSchemaStore(kv, Schema.NonEmptyString);
  const kept = yield* keys.get(PLACE_KEY);
  if (Option.isSome(kept)) {
    return kept.value;
  }
  // Two first watches at once would each make one, and the next look would see a new place.
  return yield* Effect.gen(function* makeOnce() {
    const made = yield* keys.get(PLACE_KEY);
    if (Option.isSome(made)) {
      return made.value;
    }
    const key = randomBytes(32).toString("hex");
    yield* keys.set(PLACE_KEY, key);
    return key;
  }).pipe(
    withLock("lock/place-key", {
      lease: "30 seconds",
      scope: SCOPE,
      timeout: "30 seconds",
    })
  );
}).pipe(
  Effect.mapError((): LookFailure => ({
    _tag: "ServiceUnavailable",
    message: "luma could not reach what it keeps in iii's state worker",
  }))
);

/**
 * Tells one place from another without saying either: never the address or the meeting link, nor
 * a plain hash of them, against which a guess could be checked.
 */
const placeIdOf = (eventId: string, place: string | null) =>
  placeKey.pipe(
    Effect.map((key) =>
      createHmac("sha256", key)
        .update(JSON.stringify([eventId, place ?? ""]))
        .digest("hex")
    )
  );

const look = (
  { account, event_id }: WatchedEvent,
  before: Seen<EventState> | undefined
): Effect.Effect<Seen<EventState>, LookFailure, Needs> =>
  Effect.gen(function* readWatchedEvent() {
    // A returning observer can trigger a look even at an infinite interval.
    // Treat a pause like downtime so it never consumes the unreadable limit.
    if ((yield* settings.get).checkEveryMinutes === 0) {
      return yield* Effect.fail({
        _tag: "ServiceUnavailable",
        message:
          "Event checks are off. Set checkEveryMinutes above 0 to watch an event.",
      });
    }
    if (account === undefined) {
      return yield* Effect.fail({
        message: "The watch has no calendar account.",
      });
    }
    const result = yield* Effect.result(readEvent(account, event_id));
    if (result._tag === "Failure") {
      const { failure } = result;
      if (
        before === undefined ||
        failure._tag !== "ServiceRefused" ||
        failure.status !== 404
      ) {
        // Connect carries the status, Retry-After and downtime tags watching uses.
        return yield* Effect.fail(failure);
      }
      return {
        snapshot: { ...before.snapshot, state: "canceled" },
        version: "canceled",
      } satisfies Seen<EventState>;
    }
    const event = result.success;
    if (
      event.id !== event_id ||
      !Schema.is(Instant)(event.start_at) ||
      !Schema.is(Instant)(event.end_at)
    ) {
      return yield* Effect.fail({
        message: "Luma did not return the requested event and its times.",
      });
    }
    const now = yield* Clock.currentTimeMillis;
    const { place, registration_open, spots_remaining, waitlist } =
      seenOfEvent(event);
    const place_id = yield* placeIdOf(event_id, place);
    return {
      snapshot: {
        account,
        event_id,
        start_at: event.start_at,
        end_at: event.end_at,
        place_id,
        registration_open,
        spots_remaining,
        waitlist,
        state: Date.parse(event.end_at) <= now ? "ended" : "upcoming",
      },
      // Luma's event has no revision. The watch assigns each item its own sequence number.
      version: String(now),
    } satisfies Seen<EventState>;
  });

const news = (before: EventState, now: EventState) => {
  if (now.state !== "upcoming") {
    return [];
  }
  const kinds = registrationChanges(before, now).map((kind) =>
    kind.replace(".", "_")
  );
  if (rescheduled(before, now)) {
    kinds.push("rescheduled");
  }
  if (before.place_id !== now.place_id) {
    kinds.push("place_changed");
  }
  return kinds;
};

export const eventWatching = watching({
  contract: eventWatch,
  done: ({ state }) => (state === "upcoming" ? undefined : state),
  every: settings.get.pipe(
    Effect.map(({ checkEveryMinutes }) =>
      checkEveryMinutes === 0
        ? Duration.infinity
        : Duration.minutes(checkEveryMinutes)
    )
  ),
  look,
  news,
  quota: quotaPerAccount(),
  withAccount: (thing) =>
    service.find(thing.account).pipe(
      Effect.map((found) => ({
        owner: ownerOf(found),
        thing: { ...thing, account: found.account },
      }))
    ),
});

export const forgetting = forgetsRemoved({
  contract: onAccountRemoved,
  kept: [eventWatching.kept],
  service: service.service,
});
