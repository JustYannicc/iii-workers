import { Option, Schema } from "effect";
import type { Mutable } from "effect/Types";

import { Direction, Offer } from "./contracts.ts";
import type { SearchInput } from "./contracts.ts";
import { validTime } from "./dates.ts";

const kiwiLink = (link: string) => {
  const url = URL.parse(link);
  if (
    !url ||
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    !(url.hostname === "kiwi.com" || url.hostname.endsWith(".kiwi.com"))
  ) {
    return;
  }
  return url.href;
};

const Itinerary = Schema.Struct({
  bookingUrl: Schema.String.check(Schema.isMaxLength(2048)),
  price: Offer.fields.price,
  outbound: Direction,
  inbound: Schema.optionalKey(Schema.NullOr(Direction)),
});
const decode = Schema.decodeUnknownOption(Itinerary);

const fits = (leg: typeof Direction.Type, date: string, maxStops?: number) =>
  validTime(leg.departureTime) &&
  leg.departureTime.startsWith(date) &&
  validTime(leg.arrivalTime) &&
  leg.from === leg.segments[0].from &&
  leg.to === leg.segments.at(-1)?.to &&
  leg.stops === leg.segments.length - 1 &&
  (maxStops === undefined || leg.stops <= maxStops);

const readOffer = (
  raw: typeof Itinerary.Type,
  trip: SearchInput,
  currency: string
): typeof Offer.Type | undefined => {
  const { outbound, inbound, price } = raw;
  const bookingUrl = kiwiLink(raw.bookingUrl);
  if (
    bookingUrl === undefined ||
    !fits(outbound, trip.departs, trip.maxStops)
  ) {
    return;
  }
  if (
    trip.returns === undefined
      ? Boolean(inbound)
      : !inbound || !fits(inbound, trip.returns, trip.maxStops)
  ) {
    return;
  }
  const carriers = new Set(
    [...outbound.segments, ...(inbound?.segments ?? [])].map(
      ({ carrier }) => carrier
    )
  );
  const offer: Mutable<typeof Offer.Type> = {
    price,
    currency,
    bookingUrl,
    outbound,
  };
  if (inbound) {
    offer.inbound = inbound;
  }
  if (carriers.size > 1) {
    offer.ticketWarning =
      "Flights on different airlines may be separate tickets.";
  }
  return offer;
};

export const readOffers = (
  rows: readonly unknown[],
  trip: SearchInput,
  currency: string
) => {
  const readable = rows.flatMap((row) => {
    const parsed = decode(row);
    return Option.isSome(parsed)
      ? (readOffer(parsed.value, trip, currency) ?? [])
      : [];
  });
  readable.sort((a, b) => a.price - b.price);
  const offers = readable.slice(0, trip.limit ?? 10);
  return {
    offers,
    unreadable: rows.length - readable.length,
    limited: readable.length - offers.length,
  };
};
