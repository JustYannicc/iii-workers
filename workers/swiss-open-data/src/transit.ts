// Public transport handlers: stops, boards, journeys, trips and fares from transport.opendata.ch;
// disruptions from SBB's rail traffic information on data.sbb.ch.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import type { SourceRefused } from "./contracts.ts";
import {
  departures,
  fare,
  findStations,
  journeys,
  NotFound,
  trip,
  UnexpectedAnswer,
} from "./contracts.ts";
import { Sources } from "./source.ts";
import {
  callOf,
  Connection,
  dateAndTime,
  isoOf,
  journeyOf,
  lineOf,
  Location,
  occupancyOf,
  Ride,
  stopOf,
  TRANSPORT,
  TRANSPORT_API,
} from "./transport-api.ts";

// The timetable changes twice a week and real time every 30 seconds.
const LIVE = "30 seconds";
const STOPS = "1 day";

export const findStationsLive = implement(findStations, (input) =>
  Effect.gen(function* findStationsHandler() {
    const log = yield* EvlogLogger;
    log.set({
      transit: { query: input.query, near: input.near !== undefined },
    });
    if (input.query === undefined && input.near === undefined) {
      return yield* new NotFound({
        given: "",
        what: "stop: give a query or near",
      });
    }
    const sources = yield* Sources;
    const answer = yield* sources.json(
      {
        fresh: STOPS,
        query: {
          query: input.query,
          type: "station",
          x: input.near?.latitude,
          y: input.near?.longitude,
        },
        source: TRANSPORT,
        url: `${TRANSPORT_API}/locations`,
      },
      Schema.Struct({ stations: Schema.Array(Location) })
    );
    const stations = answer.stations
      .filter((station) => (station.name ?? "") !== "")
      .slice(0, input.limit ?? 10)
      .map((station) => ({
        ...stopOf(station),
        distance_meters:
          typeof station.distance === "number"
            ? Math.round(station.distance)
            : null,
      }));
    log.set({ transit: { found: stations.length } });
    return { stations };
  })
);

export const departuresLive = implement(departures, (input) =>
  Effect.gen(function* departuresHandler() {
    const log = yield* EvlogLogger;
    log.set({
      transit: { station: input.station, arrivals: input.arrivals === true },
    });
    const sources = yield* Sources;
    const byId = /^\d{7}$/u.test(input.station);
    const answer = yield* sources.json(
      {
        fresh: LIVE,
        query: {
          datetime: input.at?.replace("T", " "),
          id: byId ? input.station : undefined,
          limit: input.limit ?? 15,
          showCancelled: 1,
          station: byId ? undefined : input.station,
          "transportations[]": input.modes,
          type: input.arrivals === true ? "arrival" : "departure",
        },
        source: TRANSPORT,
        url: `${TRANSPORT_API}/stationboard`,
      },
      Schema.Struct({
        station: Schema.optionalKey(Schema.NullOr(Location)),
        stationboard: Schema.optionalKey(Schema.NullOr(Schema.Array(Ride))),
      })
    );
    if (answer.station === null || answer.station === undefined) {
      return yield* new NotFound({ given: input.station, what: "station" });
    }
    const board = (answer.stationboard ?? []).map((ride) => ({
      at: callOf(ride.stop ?? {}, ride.cancelled === true),
      line: lineOf(ride),
      occupancy_first: occupancyOf(ride.capacity1st),
      occupancy_second: occupancyOf(ride.capacity2nd),
      trip: ride.trip ?? null,
    }));
    log.set({ transit: { departures: board.length } });
    return { departures: board, station: stopOf(answer.station) };
  })
);

/** A connection decoded, kept with the planner's own words for asking its fare. */
const decodeConnection = (raw: Schema.Json) =>
  Schema.decodeUnknownEffect(Connection)(raw).pipe(
    Effect.map((decoded) => ({ decoded, raw })),
    Effect.mapError(
      (issue) =>
        new UnexpectedAnswer({
          reason: String(issue).slice(0, 300),
          source: TRANSPORT,
        })
    )
  );

const connectionsOf = (input: {
  readonly from: string;
  readonly to: string;
  readonly via?: readonly string[] | undefined;
  readonly at?: string | undefined;
  readonly arrive_by?: boolean | undefined;
  readonly modes?: readonly string[] | undefined;
  readonly limit?: number | undefined;
  readonly page?: number | undefined;
}) =>
  Effect.gen(function* connections() {
    const sources = yield* Sources;
    const { date, time } = dateAndTime(input.at);
    const answer = yield* sources.json(
      {
        fresh: LIVE,
        query: {
          date,
          from: input.from,
          isArrivalTime: input.arrive_by === true ? 1 : undefined,
          limit: input.limit ?? 4,
          page: input.page,
          time,
          to: input.to,
          "transportations[]": input.modes,
          "via[]": input.via,
        },
        source: TRANSPORT,
        url: `${TRANSPORT_API}/connections`,
      },
      Schema.Struct({
        // Kept as given too: a fare is asked for the connection exactly as the planner wrote it.
        connections: Schema.optionalKey(
          Schema.NullOr(Schema.Array(Schema.Json))
        ),
        from: Schema.optionalKey(Schema.NullOr(Location)),
        to: Schema.optionalKey(Schema.NullOr(Location)),
      })
    );
    if (answer.from === null || answer.from === undefined) {
      return yield* new NotFound({
        given: input.from,
        what: "place to start from",
      });
    }
    if (answer.to === null || answer.to === undefined) {
      return yield* new NotFound({ given: input.to, what: "destination" });
    }
    // oxlint-disable-next-line unicorn/no-array-method-this-argument -- Effect.forEach, whose second argument is the function, not a thisArg
    return yield* Effect.forEach(answer.connections ?? [], decodeConnection);
  });

export const journeysLive = implement(journeys, (input) =>
  Effect.gen(function* journeysHandler() {
    const log = yield* EvlogLogger;
    log.set({ transit: { from: input.from, to: input.to, at: input.at } });
    const found = yield* connectionsOf(input);
    log.set({ transit: { journeys: found.length } });
    return { journeys: found.map(({ decoded }) => journeyOf(decoded)) };
  })
);

export const tripLive = implement(trip, (input) =>
  Effect.gen(function* tripHandler() {
    const log = yield* EvlogLogger;
    log.set({ transit: { trip: input.id } });
    const sources = yield* Sources;
    const answer = yield* sources.json(
      {
        fresh: LIVE,
        query: { date: input.date, id: input.id },
        source: TRANSPORT,
        url: `${TRANSPORT_API}/trip`,
      },
      Schema.Struct({
        trips: Schema.optionalKey(Schema.NullOr(Schema.Array(Ride))),
      })
    );
    const [ride] = answer.trips ?? [];
    if (ride === undefined) {
      return yield* new NotFound({ given: input.id, what: "trip" });
    }
    return {
      line: lineOf(ride),
      stops: (ride.passList ?? []).map((stop) =>
        callOf(stop, ride.cancelled === true)
      ),
    };
  })
);

const Prices = Schema.Struct({
  full: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  halfFare: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
});

const pricesOf = (prices: typeof Prices.Type | undefined) => ({
  full: prices?.full ?? null,
  half_fare: prices?.halfFare ?? null,
});

const sameMoment = (left: string | null, right: string) =>
  left !== null && Date.parse(left) === Date.parse(right);

export const fareLive = implement(fare, (input) =>
  Effect.gen(function* fareHandler() {
    const log = yield* EvlogLogger;
    log.set({
      transit: { departure: input.departure, from: input.from, to: input.to },
    });
    // The price is asked for one connection exactly as the planner gave it, so it is planned again
    // for the minute it leaves and matched by its departure.
    const local = new Date(Date.parse(input.departure));
    if (Number.isNaN(local.getTime())) {
      return yield* new NotFound({
        given: input.departure,
        what: "departure time",
      });
    }
    const at = new Intl.DateTimeFormat("sv-SE", {
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      month: "2-digit",
      timeZone: "Europe/Zurich",
      year: "numeric",
    })
      .format(local)
      .replace(" ", "T");
    const found = yield* connectionsOf({
      at,
      from: input.from,
      limit: 6,
      to: input.to,
      via: input.via,
    });
    const connection = found.find(({ decoded }) =>
      sameMoment(isoOf(decoded.from.departure), input.departure)
    );
    if (connection === undefined) {
      return yield* new NotFound({
        given: `${input.from} → ${input.to} at ${input.departure}`,
        what: "journey",
      });
    }
    const sources = yield* Sources;
    const priced = yield* sources
      .json(
        {
          body: { json: connection.raw },
          fresh: "1 hour",
          source: TRANSPORT,
          url: `${TRANSPORT_API}/fare`,
        },
        Schema.Struct({
          currency: Schema.String,
          fares: Schema.Struct({
            "1st": Schema.optionalKey(Prices),
            "2nd": Schema.optionalKey(Prices),
          }),
          product: Schema.optionalKey(Schema.String),
        })
      )
      .pipe(
        // 400: it cannot be priced; 404: no price exists. Neither is the caller's mistake.
        Effect.catchIf(
          (failure): failure is SourceRefused =>
            failure._tag === "SourceRefused" &&
            (failure.status === 400 || failure.status === 404),
          () =>
            Effect.fail(
              new NotFound({
                given: `${input.from} → ${input.to} at ${input.departure}`,
                what: "fare",
              })
            )
        )
      );
    log.set({ transit: { currency: priced.currency } });
    return {
      currency: priced.currency,
      first: pricesOf(priced.fares["1st"]),
      journey: journeyOf(connection.decoded),
      product: priced.product ?? "",
      second: pricesOf(priced.fares["2nd"]),
    };
  })
);
