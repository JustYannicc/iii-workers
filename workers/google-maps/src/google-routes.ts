// Routes API answers as this worker reads them, the fields it names for each request, and how a
// waypoint is written for Google. Google leaves out a number that is zero, and writes durations as
// seconds with an s: "754s".
import { Schema } from "effect";

import type { TravelMode, Waypoint } from "./contracts.ts";
import { Money } from "./google-places.ts";

const optional = Schema.optionalKey;

const ROUTE_FIELDS = [
  "routes.description",
  "routes.distanceMeters",
  "routes.duration",
  "routes.warnings",
  "routes.routeLabels",
  "routes.polyline.encodedPolyline",
  "routes.legs.distanceMeters",
  "routes.legs.duration",
  "routes.legs.startLocation.latLng",
  "routes.legs.endLocation.latLng",
];

const STEP_FIELDS = [
  "routes.legs.steps.distanceMeters",
  "routes.legs.steps.staticDuration",
  "routes.legs.steps.navigationInstruction",
];

// Which train or bus, from where to where: only on transit steps.
const TRANSIT_STEP_FIELDS = [
  "routes.legs.steps.transitDetails.headsign",
  "routes.legs.steps.transitDetails.stopCount",
  "routes.legs.steps.transitDetails.stopDetails",
  "routes.legs.steps.transitDetails.transitLine.name",
  "routes.legs.steps.transitDetails.transitLine.nameShort",
];

/** The field mask of a route request: steps, tolls and fares only when they can be there. */
export const routeFields = (wanted: {
  readonly steps: boolean;
  readonly tolls: boolean;
  readonly transit: boolean;
}) =>
  [
    ...ROUTE_FIELDS,
    ...(wanted.steps ? STEP_FIELDS : []),
    ...(wanted.steps && wanted.transit ? TRANSIT_STEP_FIELDS : []),
    ...(wanted.tolls ? ["routes.travelAdvisory.tollInfo"] : []),
    ...(wanted.transit ? ["routes.travelAdvisory.transitFare"] : []),
  ].join(",");

export const MATRIX_FIELDS =
  "originIndex,destinationIndex,status,condition,distanceMeters,duration";

const LatLng = Schema.Struct({
  latLng: Schema.Struct({ latitude: Schema.Finite, longitude: Schema.Finite }),
});

const Stop = Schema.Struct({ name: optional(Schema.String) });

export const GoogleTransit = Schema.Struct({
  headsign: optional(Schema.String),
  stopCount: optional(Schema.Int),
  stopDetails: optional(
    Schema.Struct({
      arrivalStop: optional(Stop),
      arrivalTime: optional(Schema.String),
      departureStop: optional(Stop),
      departureTime: optional(Schema.String),
    })
  ),
  transitLine: optional(
    Schema.Struct({
      name: optional(Schema.String),
      nameShort: optional(Schema.String),
    })
  ),
});

const GoogleLeg = Schema.Struct({
  distanceMeters: optional(Schema.Int),
  duration: optional(Schema.String),
  endLocation: optional(LatLng),
  startLocation: optional(LatLng),
  steps: optional(
    Schema.Array(
      Schema.Struct({
        distanceMeters: optional(Schema.Int),
        navigationInstruction: optional(
          Schema.Struct({
            instructions: optional(Schema.String),
            maneuver: optional(Schema.String),
          })
        ),
        staticDuration: optional(Schema.String),
        transitDetails: optional(GoogleTransit),
      })
    )
  ),
});

export const GoogleRoutes = Schema.Struct({
  routes: optional(
    Schema.Array(
      Schema.Struct({
        description: optional(Schema.String),
        distanceMeters: optional(Schema.Int),
        duration: optional(Schema.String),
        legs: optional(Schema.Array(GoogleLeg)),
        polyline: optional(
          Schema.Struct({ encodedPolyline: optional(Schema.String) })
        ),
        routeLabels: optional(Schema.Array(Schema.String)),
        travelAdvisory: optional(
          Schema.Struct({
            tollInfo: optional(
              Schema.Struct({ estimatedPrice: optional(Schema.Array(Money)) })
            ),
            transitFare: optional(Money),
          })
        ),
        warnings: optional(Schema.Array(Schema.String)),
      })
    )
  ),
});

// A left-out index is 0; a left-out status is OK; a left-out condition could not be settled.
export const GoogleTrips = Schema.Array(
  Schema.Struct({
    condition: optional(Schema.String),
    destinationIndex: optional(Schema.Int),
    distanceMeters: optional(Schema.Int),
    duration: optional(Schema.String),
    originIndex: optional(Schema.Int),
    status: optional(
      Schema.Struct({
        code: optional(Schema.Int),
        message: optional(Schema.String),
      })
    ),
  })
);

/** "754s" as 754; nothing, or something else, as 0. */
export const secondsOf = (duration: string | undefined) => {
  const seconds = Number(duration?.replace(/s$/u, "") ?? 0);
  return Number.isFinite(seconds) ? Math.round(seconds) : 0;
};

/** Live traffic is for the road; Google refuses a routing preference for any other mode. */
export const routingOf = (traffic: boolean | undefined, mode: TravelMode) =>
  traffic === true && (mode === "DRIVE" || mode === "TWO_WHEELER")
    ? "TRAFFIC_AWARE"
    : undefined;

export const googleWaypoint = (waypoint: Waypoint) => {
  if ("address" in waypoint) {
    return { address: waypoint.address };
  }
  if ("place_id" in waypoint) {
    return { placeId: waypoint.place_id };
  }
  return {
    location: {
      latLng: { latitude: waypoint.latitude, longitude: waypoint.longitude },
    },
  };
};
