import { Clock, Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { FlightSearchFailed, search } from "./contracts.ts";
import type { SearchInput } from "./contracts.ts";
import { validDate } from "./dates.ts";
import { googleLink } from "./google.ts";
import { findOffers } from "./kiwi.ts";
import { readOffers } from "./offers.ts";
import { settings } from "./settings.ts";

const checkDates = ({ departs, returns }: SearchInput, today: string) => {
  if (!validDate(departs) || (returns !== undefined && !validDate(returns))) {
    return new FlightSearchFailed({ reason: "invalid_date" });
  }
  if (departs < today) {
    return new FlightSearchFailed({ reason: "past_date" });
  }
  return returns !== undefined && returns < departs
    ? new FlightSearchFailed({ reason: "return_before_departure" })
    : undefined;
};

export const searchOffers = (trip: SearchInput) =>
  Effect.gen(function* searchOffersEffect() {
    const defaults = yield* settings.get;
    const currency = trip.currency ?? defaults.currency;
    const askedAt = new Date(yield* Clock.currentTimeMillis).toISOString();
    const problem = checkDates(trip, askedAt.slice(0, 10));
    if (problem) {
      return yield* problem;
    }
    const reply = yield* findOffers(trip, currency).pipe(
      Effect.mapError(
        ({ reason }) =>
          new FlightSearchFailed({
            reason:
              reason === "refused" || reason === "failed"
                ? "unavailable"
                : reason,
          })
      )
    );
    const { offers, unreadable, limited } = readOffers(
      reply.itineraries,
      trip,
      reply.currency
    );
    const googleFlightsUrl = googleLink(
      trip,
      { ...defaults, currency },
      offers[0]?.outbound
    );
    const notices: string[] = [];
    if (unreadable > 0) {
      notices.push(
        `Could not read or verify ${unreadable} of Kiwi.com's offers.`
      );
    }
    if (limited > 0) {
      notices.push(`The result limit left out ${limited} more offers.`);
    }
    if (googleFlightsUrl === undefined) {
      notices.push(
        "No Google Flights link. Supply both airport codes or try a trip with a readable offer."
      );
    }
    if (reply.currency !== currency) {
      notices.push(
        "Kiwi.com returned a different currency from the one requested."
      );
    }
    const result = {
      offers,
      notices,
      unreadable,
      limited,
      askedAt,
      source: "Kiwi.com" as const,
      total: reply.resultsCount,
      omitted: unreadable + limited > 0,
    };
    return googleFlightsUrl === undefined
      ? result
      : { ...result, googleFlightsUrl };
  });

export const searchLive = implement(search, (trip) =>
  Effect.gen(function* searchHandler() {
    const log = yield* EvlogLogger;
    const result = yield* searchOffers(trip);
    log.set({
      flights: {
        total: result.total,
        unreadable: result.unreadable,
        shown: result.offers.length,
      },
    });
    return result;
  })
);
