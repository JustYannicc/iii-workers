/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// transport.opendata.ch's answers, and how they become this worker's stops, calls and journeys.
// Its JSON API is used rather than its MCP server because the server answers in prose: no ids,
// no numbers, no trips, no fares.
import { Schema } from "effect";

import type { Call, Journey, Stop } from "./contracts.ts";

export const TRANSPORT = "transport.opendata.ch";
export const TRANSPORT_API = "https://transport.opendata.ch/v1";

const nullable = <S extends Schema.Top>(schema: S) =>
  Schema.optionalKey(Schema.NullOr(schema));

const Coordinate = Schema.Struct({
  x: nullable(Schema.Finite),
  y: nullable(Schema.Finite),
});

export const Location = Schema.Struct({
  coordinate: nullable(Coordinate),
  distance: nullable(Schema.Finite),
  id: nullable(Schema.String),
  name: nullable(Schema.String),
});
type Location = typeof Location.Type;

const Prognosis = Schema.Struct({
  arrival: nullable(Schema.String),
  capacity1st: nullable(Schema.Finite),
  capacity2nd: nullable(Schema.Finite),
  departure: nullable(Schema.String),
  platform: nullable(Schema.String),
});

export const Checkpoint = Schema.Struct({
  arrival: nullable(Schema.String),
  cancelled: nullable(Schema.Boolean),
  delay: nullable(Schema.Finite),
  departure: nullable(Schema.String),
  location: nullable(Location),
  platform: nullable(Schema.String),
  prognosis: nullable(Prognosis),
  station: nullable(Location),
});
type Checkpoint = typeof Checkpoint.Type;

const TripId = Schema.Struct({ date: Schema.String, id: Schema.String });

export const Ride = Schema.Struct({
  cancelled: nullable(Schema.Boolean),
  capacity1st: nullable(Schema.Finite),
  capacity2nd: nullable(Schema.Finite),
  category: nullable(Schema.String),
  number: nullable(Schema.String),
  operator: nullable(Schema.String),
  passList: nullable(Schema.Array(Checkpoint)),
  stop: nullable(Checkpoint),
  to: nullable(Schema.String),
  trip: nullable(TripId),
});
type Ride = typeof Ride.Type;

const Section = Schema.Struct({
  arrival: Checkpoint,
  departure: Checkpoint,
  journey: nullable(Ride),
  walk: nullable(
    Schema.Struct({
      duration: nullable(Schema.Union([Schema.Finite, Schema.String])),
    })
  ),
});

export const Connection = Schema.Struct({
  capacity1st: nullable(Schema.Finite),
  capacity2nd: nullable(Schema.Finite),
  duration: nullable(Schema.String),
  from: Checkpoint,
  products: nullable(Schema.Array(Schema.String)),
  sections: nullable(Schema.Array(Section)),
  to: Checkpoint,
  transfers: nullable(Schema.Finite),
});
export type Connection = typeof Connection.Type;

/** "2026-12-11T08:32:00+0100" as ISO 8601 with a colon in the offset. */
export const isoOf = (value: string | null | undefined): string | null =>
  value === null || value === undefined || value === ""
    ? null
    : value.replace(
        /(?<hours>[+-]\d{2})(?<minutes>\d{2})$/u,
        "$<hours>:$<minutes>"
      );

/** "00d00:56:00" in seconds. */
export const secondsOf = (
  value: string | number | null | undefined
): number => {
  if (typeof value === "number") {
    return Math.round(value);
  }
  const match =
    /^(?:(?<days>\d+)d)?(?<hours>\d{2}):(?<minutes>\d{2}):(?<seconds>\d{2})$/u.exec(
      value ?? ""
    );
  if (match === null) {
    return 0;
  }
  const {
    days = "0",
    hours = "0",
    minutes = "0",
    seconds = "0",
  } = match.groups ?? {};
  return (
    Number(days) * 86_400 +
    Number(hours) * 3600 +
    Number(minutes) * 60 +
    Number(seconds)
  );
};

export const occupancyOf = (value: number | null | undefined) => {
  if (value === 1) {
    return "low" as const;
  }
  if (value === 2) {
    return "medium" as const;
  }
  return value === 3 ? ("high" as const) : ("unknown" as const);
};

export const stopOf = (location: Location | null | undefined): Stop => {
  const latitude = location?.coordinate?.x;
  const longitude = location?.coordinate?.y;
  return {
    id: location?.id ?? null,
    location:
      typeof latitude === "number" && typeof longitude === "number"
        ? { latitude, longitude }
        : null,
    name: location?.name ?? "",
  };
};

/** A stop of a ride; `cancelled` is what the source says of the whole ride, if it says it. */
export const callOf = (point: Checkpoint, cancelled?: boolean | null): Call => {
  const planned = point.platform ?? null;
  const announced = point.prognosis?.platform ?? null;
  return {
    arrival: isoOf(point.arrival),
    // A ride that runs can still leave a stop out.
    cancelled:
      cancelled === true ? true : (point.cancelled ?? cancelled ?? null),
    delay_minutes:
      typeof point.delay === "number" ? Math.round(point.delay) : null,
    departure: isoOf(point.departure),
    expected_arrival: isoOf(point.prognosis?.arrival),
    expected_departure: isoOf(point.prognosis?.departure),
    expected_platform:
      announced !== null && announced !== planned ? announced : null,
    platform: planned,
    stop: stopOf(point.station ?? point.location),
  };
};

export const lineOf = (ride: Ride) => {
  const category = ride.category ?? "";
  const number = ride.number ?? null;
  return {
    category,
    direction: ride.to ?? null,
    name: [category, number]
      .filter((part) => part !== null && part !== "")
      .join(" "),
    number,
    operator: ride.operator ?? null,
  };
};

export const journeyOf = (connection: Connection): Journey => ({
  duration_seconds: secondsOf(connection.duration),
  from: callOf(connection.from),
  legs: (connection.sections ?? []).map((section) => {
    const ride = section.journey ?? null;
    return {
      from: callOf(section.departure),
      kind: ride === null ? ("walk" as const) : ("ride" as const),
      line: ride === null ? null : lineOf(ride),
      stops:
        ride === null
          ? []
          : (ride.passList ?? []).map((stop) => callOf(stop, ride.cancelled)),
      to: callOf(section.arrival),
      trip: ride?.trip ?? null,
      walk_seconds:
        ride === null ? secondsOf(section.walk?.duration ?? null) : null,
    };
  }),
  occupancy_first: occupancyOf(connection.capacity1st),
  occupancy_second: occupancyOf(connection.capacity2nd),
  products: [...(connection.products ?? [])],
  to: callOf(connection.to),
  transfers: Math.round(connection.transfers ?? 0),
});

/** Swiss local "YYYY-MM-DDThh:mm" as the API's date and time. */
export const dateAndTime = (at: string | undefined) =>
  at === undefined
    ? { date: undefined, time: undefined }
    : { date: at.slice(0, 10), time: at.slice(11, 16) };
