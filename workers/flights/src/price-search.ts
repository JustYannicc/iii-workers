import { createHash } from "node:crypto";

import { Clock, Duration, Effect, Schema, Semaphore } from "effect";
import type { Mutable } from "effect/Types";
import type { LookFailure } from "iii-effect-adapters/watch";
import { privateState } from "iii-effect/private-state";

import { Fare } from "./contracts.ts";
import type { Direction, WatchedTrip } from "./contracts.ts";
import { findOffers } from "./kiwi.ts";
import { readOffers } from "./offers.ts";

const scope = "flights.price-checks";
const problem = Schema.Literals([
  "refused",
  "failed",
  "setup",
  "unavailable",
  "unreadable",
  "currency",
  "unfinished",
]);
const failures: Record<typeof problem.Type, LookFailure> = {
  refused: { message: "Kiwi.com refused the search." },
  failed: { message: "Kiwi.com refused the search or could not be reached." },
  setup: { message: "Add and approve the kiwi server in mcp-client." },
  unreadable: { message: "Kiwi.com returned an unreadable answer." },
  currency: { message: "Kiwi.com returned a different currency." },
  unavailable: {
    _tag: "ServiceUnavailable",
    message: "No answer came back from the flight search.",
  },
  unfinished: {
    _tag: "ServiceUnavailable",
    message: "The last search did not finish.",
  },
};
const Attempt = Schema.Struct({
  key: Schema.String,
  at: Schema.Finite,
  error: Schema.optionalKey(problem),
  fare: Schema.optionalKey(Fare),
});
type Attempted = typeof Attempt.Type;
const searches = privateState("flights", [scope]).scope(scope, Attempt);

export const unavailable = (message: string): LookFailure => ({
  _tag: "ServiceUnavailable",
  message,
});
export const stateUnavailable = () =>
  unavailable("Could not check the saved searches. Try again later.");

export const tripKey = (trip: WatchedTrip) =>
  createHash("sha256")
    .update(
      JSON.stringify([
        trip.from,
        trip.to,
        trip.departs,
        trip.returns,
        trip.adults,
        trip.maxStops,
        trip.cabin,
        trip.currency,
      ])
    )
    .digest("hex");

const interval = (hours: number) =>
  Duration.toMillis(Duration.hours(Math.max(12, hours)));

// A stopped watch still counts. Only discard an attempt once asking again is safe.
export const discardOld = (now: number, hours: number) =>
  Effect.gen(function* discardExpired() {
    for (const old of yield* searches.list) {
      if (now - old.at >= interval(hours)) {
        yield* searches.swap(old.key, null, old);
      }
    }
  }).pipe(Effect.mapError(stateUnavailable));

const times = (leg: typeof Direction.Type) => ({
  departureTime: leg.departureTime,
  arrivalTime: leg.arrivalTime,
  airlines: leg.segments.map(({ carrier, carrierName }) => ({
    carrier,
    carrierName,
  })),
});

const cheapest = (trip: WatchedTrip, currency: string, at: number) =>
  Effect.gen(function* cheapestFare() {
    const reply = yield* findOffers(trip, currency);
    if (reply.currency !== currency) {
      return { error: "currency" as const };
    }
    const [offer] = readOffers(reply.itineraries, trip, currency).offers;
    if (offer === undefined) {
      return {};
    }
    const fare: Mutable<typeof Fare.Type> = {
      askedAt: new Date(at).toISOString(),
      price: offer.price,
      bookingUrl: offer.bookingUrl,
      outbound: times(offer.outbound),
    };
    if (offer.inbound !== undefined) {
      fare.inbound = times(offer.inbound);
    }
    return { fare };
  });

export const failureOf = (error: typeof problem.Type) => failures[error];

const check = (
  trip: WatchedTrip,
  currency: string,
  hours: number,
  key: string
) =>
  Effect.gen(function* checkPrice() {
    const previous = yield* searches
      .get(key)
      .pipe(Effect.mapError(stateUnavailable));
    const now = yield* Clock.currentTimeMillis;
    if (previous && now - previous.at < interval(hours)) {
      return previous;
    }

    // Reserve before sending. Even if the worker dies or the adapter times out,
    // the full 30-second look window plus the interval remains covered.
    const reserved: Attempted = {
      key,
      at: now + 30_000,
      error: "unfinished",
    };
    const claimed = yield* searches
      .swap(key, reserved, previous ?? undefined)
      .pipe(Effect.mapError(stateUnavailable));
    if (!claimed) {
      return yield* Effect.fail(stateUnavailable());
    }
    const at = yield* Clock.currentTimeMillis;
    // The reservation itself can span midnight.
    if (at >= Date.parse(trip.departs)) {
      return;
    }
    const result = yield* Effect.result(cheapest(trip, currency, at));
    const attempt: Attempted = {
      key,
      at,
      ...(result._tag === "Success"
        ? result.success
        : { error: result.failure.reason }),
    };
    const saved = yield* searches
      .swap(key, attempt, reserved)
      .pipe(Effect.mapError(stateUnavailable));
    if (!saved) {
      return yield* Effect.fail(stateUnavailable());
    }
    return attempt;
  });

// The shared watch serializes one whole thing, including its limit. Wait for
// the same search at any limit so simultaneous chats get the same answer.
export const sharedSearch = () => {
  const busy = new Map<string, { lock: Semaphore.Semaphore; users: number }>();
  return (trip: WatchedTrip, currency: string, hours: number) => {
    const key = tripKey(trip);
    return Effect.acquireUseRelease(
      Effect.sync(() => {
        const entry = busy.get(key) ?? {
          lock: Semaphore.makeUnsafe(1),
          users: 0,
        };
        entry.users += 1;
        busy.set(key, entry);
        return entry;
      }),
      ({ lock }) => lock.withPermit(check(trip, currency, hours, key)),
      (entry) =>
        Effect.sync(() => {
          entry.users -= 1;
          if (entry.users === 0) {
            busy.delete(key);
          }
        })
    );
  };
};
