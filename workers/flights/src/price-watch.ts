import { Clock, Duration, Effect, Option, Schema, Semaphore } from "effect";
import type { Mutable } from "effect/Types";
import { call, CurrentInvocation } from "iii-effect";
import { watching } from "iii-effect-adapters/watch";
import type { LookFailure, Seen } from "iii-effect-adapters/watch";
import { stateList } from "iii-effect/state";

import { FlightSearchFailed, PriceTrip, priceWatch } from "./contracts.ts";
import type { PriceSnapshot, WatchedTrip } from "./contracts.ts";
import { validDate } from "./dates.ts";
import {
  discardOld,
  failureOf,
  sharedSearch,
  stateUnavailable,
  tripKey,
  unavailable,
} from "./price-search.ts";
import { settings } from "./settings.ts";

const travelDay = (date: string, now: number) => now >= Date.parse(date);

const list = Schema.decodeUnknownEffect(Schema.Array(Schema.Unknown));
const stored = Schema.decodeUnknownOption(
  Schema.Struct({
    status: Schema.String,
    thing: PriceTrip,
    watch_id: Schema.String,
  })
);
const isStart = Schema.is(Schema.Struct({ watch_id: Schema.String }));
const paused = () =>
  unavailable(
    "Price checks are off until the interval is set to at least 12 hours."
  );

const admission = () => {
  // A start owns its place until the handler's scope closes, including the
  // adapter's write after look returns. Count it even during that first search.
  const starting = new Set<{ key: string }>();
  const starts = Semaphore.makeUnsafe(1);
  return (trip: WatchedTrip) =>
    Effect.gen(function* pinTrip() {
      if (
        !validDate(trip.departs) ||
        (trip.returns !== undefined && !validDate(trip.returns))
      ) {
        return yield* new FlightSearchFailed({ reason: "invalid_date" });
      }
      if (trip.returns !== undefined && trip.returns < trip.departs) {
        return yield* new FlightSearchFailed({
          reason: "return_before_departure",
        });
      }
      const defaults = yield* settings.get;
      const now = yield* Clock.currentTimeMillis;
      const done = travelDay(trip.departs, now);
      if (!done && defaults.checkEveryHours === 0) {
        return yield* Effect.fail(paused());
      }
      const input = (yield* CurrentInvocation)?.payload;
      const watchId = isStart(input) ? input.watch_id : undefined;
      const trips = new Set([...starting].map(({ key }) => key));
      const records = yield* call(stateList, {
        scope: `watches/${priceWatch.prefix}`,
      }).pipe(
        Effect.flatMap(list),
        // A record of another version doesn't run, so it must not keep new watches from starting.
        Effect.map((rows) =>
          rows.flatMap((row) => Option.toArray(stored(row)))
        ),
        Effect.mapError(stateUnavailable)
      );
      const previous = records.find((record) => record.watch_id === watchId);
      const pinned = {
        ...trip,
        adults: trip.adults ?? 1,
        cabin: trip.cabin ?? "economy",
        currency:
          trip.currency ?? previous?.thing.currency ?? defaults.currency,
      };
      if (done) {
        return pinned;
      }
      const key = tripKey(pinned);
      for (const { status, thing } of records) {
        if (status === "active") {
          trips.add(tripKey(thing));
        }
      }
      if (!trips.has(key) && trips.size >= 10) {
        return yield* Effect.fail({
          message:
            "Ten different trips are already being watched. Stop a watch with flights::prices::unwatch before adding another trip.",
        });
      }
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          const slot = { key };
          starting.add(slot);
          return slot;
        }),
        (slot) =>
          Effect.sync(() => {
            starting.delete(slot);
          })
      );
      yield* discardOld(now, defaults.checkEveryHours);
      return pinned;
    }).pipe((start) => starts.withPermit(start));
};

type State = Pick<PriceSnapshot, "travelDay"> & Partial<PriceSnapshot>;

export const priceWatching = () => {
  const search = sharedSearch();
  // By thing, the failed search it has counted: a chat that is back looks again and is handed the
  // same failure, which must not bring the watch closer to giving up.
  const counted = new Map<string, number>();
  const failed = (trip: WatchedTrip, at: number, failure: LookFailure) => {
    const thing = JSON.stringify([tripKey(trip), trip.under]);
    if (counted.get(thing) === at) {
      return unavailable(failure.message);
    }
    counted.set(thing, at);
    return failure;
  };
  const look = (trip: WatchedTrip, before: Seen<State> | undefined) =>
    Effect.gen(function* lookAtPrice() {
      const { from, to, departs, returns, under, currency } = trip;
      if (currency === undefined) {
        return yield* Effect.fail(
          unavailable("Start the watch again with a currency.")
        );
      }
      const route: Mutable<
        Pick<
          PriceSnapshot,
          "currency" | "departs" | "from" | "returns" | "to" | "under"
        >
      > = { from, to, departs, under, currency };
      if (returns !== undefined) {
        route.returns = returns;
      }
      const finished = () =>
        ({
          snapshot: {
            ...route,
            askedAt: null,
            hasPrice: false,
            ...before?.snapshot,
            travelDay: true,
          },
          version: "travel_day",
        }) satisfies Seen<PriceSnapshot>;
      if (travelDay(departs, yield* Clock.currentTimeMillis)) {
        return finished();
      }
      const { checkEveryHours } = yield* settings.get;
      if (checkEveryHours === 0) {
        return yield* Effect.fail(paused());
      }
      const attempt = yield* search(trip, currency, checkEveryHours);
      if (!attempt || travelDay(departs, yield* Clock.currentTimeMillis)) {
        return finished();
      }
      const { at, error, fare } = attempt;
      if (error !== undefined) {
        return yield* Effect.fail(failed(trip, at, failureOf(error)));
      }
      const last =
        fare === undefined
          ? before?.snapshot.last
          : { ...fare, isUnder: fare.price < under };
      const snapshot: Mutable<PriceSnapshot> = {
        ...route,
        askedAt: new Date(at).toISOString(),
        travelDay: false,
        hasPrice: fare !== undefined,
      };
      if (last !== undefined) {
        snapshot.last = last;
      }
      return { snapshot, version: String(at) } satisfies Seen<PriceSnapshot>;
    });

  return watching({
    contract: priceWatch,
    done: ({ travelDay: done }: State) => (done ? "travel_day" : undefined),
    // A minute more than a search is kept for: a look right at its end would be handed the old
    // answer, and the next one would only come another interval later.
    every: settings.get.pipe(
      Effect.map(({ checkEveryHours }) =>
        checkEveryHours === 0
          ? Duration.infinity
          : Duration.sum(
              Duration.hours(Math.max(12, checkEveryHours)),
              Duration.minutes(1)
            )
      )
    ),
    look,
    news: (before: State, now: State) =>
      !now.travelDay &&
      now.hasPrice === true &&
      now.last?.isUnder === true &&
      before.last?.isUnder !== true
        ? ["under_the_limit"]
        : [],
    pin: admission(),
  });
};
