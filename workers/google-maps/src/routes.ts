import { given } from "connect/service";
// Routes API: one route, or a matrix of trips. Without live traffic and with at most 10 stops a
// route stays at the Essentials rate; traffic is Pro, TWO_WHEELER Enterprise, and tolls and
// fuel-efficient routes cost more again. Steps are asked for only when wanted: they cost nothing
// more but make a long route's answer many times larger.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import {
  BROWSER,
  CannotCombine,
  computeRoute,
  NeedsAnotherRoute,
  routeMatrix,
  TooManyTrips,
} from "./contracts.ts";
import type { Route, Waypoint } from "./contracts.ts";
import { defined } from "./defined.ts";
import { priceOf } from "./google-places.ts";
import type { Money } from "./google-places.ts";
import type { GoogleTransit } from "./google-routes.ts";
import {
  googleWaypoint,
  GoogleRoutes,
  GoogleTrips,
  MATRIX_FIELDS,
  routeFields,
  routingOf,
  secondsOf,
} from "./google-routes.ts";
import { mapsUrl } from "./links.ts";
import { routes } from "./service.ts";
import { localeFor, settings } from "./settings.ts";

// Google allows 625 trips in a matrix, and 100 by transit.
const MOST_TRANSIT_TRIPS = 100;

const moneyOf = (money: typeof Money.Type) => ({
  currency: money.currencyCode,
  price: priceOf(money),
});

const transitOf = (transit: typeof GoogleTransit.Type) =>
  defined({
    arrival_stop: transit.stopDetails?.arrivalStop?.name,
    arrival_time: transit.stopDetails?.arrivalTime,
    departure_stop: transit.stopDetails?.departureStop?.name,
    departure_time: transit.stopDetails?.departureTime,
    headsign: transit.headsign,
    line: transit.transitLine?.nameShort ?? transit.transitLine?.name,
    stops: transit.stopCount,
  });

const routeOf = (
  route: NonNullable<typeof GoogleRoutes.Type.routes>[number]
): Route => ({
  distance_meters: route.distanceMeters ?? 0,
  duration_seconds: secondsOf(route.duration),
  labels: route.routeLabels ?? [],
  legs: (route.legs ?? []).map((leg) => ({
    distance_meters: leg.distanceMeters ?? 0,
    duration_seconds: secondsOf(leg.duration),
    steps: (leg.steps ?? []).map((step) => ({
      distance_meters: step.distanceMeters ?? 0,
      duration_seconds: secondsOf(step.staticDuration),
      ...defined({
        instruction: step.navigationInstruction?.instructions,
        maneuver: step.navigationInstruction?.maneuver,
        transit:
          step.transitDetails === undefined
            ? undefined
            : transitOf(step.transitDetails),
      }),
    })),
    ...defined({
      end: leg.endLocation?.latLng,
      start: leg.startLocation?.latLng,
    }),
  })),
  warnings: route.warnings ?? [],
  ...defined({
    description: route.description,
    fare:
      route.travelAdvisory?.transitFare === undefined
        ? undefined
        : moneyOf(route.travelAdvisory.transitFare),
    polyline: route.polyline?.encodedPolyline,
    tolls: route.travelAdvisory?.tollInfo?.estimatedPrice?.map(moneyOf),
  }),
});

export const computeRouteLive = implement(computeRoute, (input) =>
  Effect.gen(function* computeRouteHandler() {
    const log = yield* EvlogLogger;
    const { language, units } = yield* localeFor(input);
    const mode = input.mode ?? "DRIVE";
    // Google arrives by a time only on public transport; Maps on the web does it for the rest.
    if (input.arrival_time !== undefined && mode !== "TRANSIT") {
      return yield* new NeedsAnotherRoute({
        capability: "arriving by a time other than by public transport",
        route: BROWSER,
      });
    }
    const via = input.via ?? [];
    const { avoid } = input;
    const road = mode === "DRIVE" || mode === "TWO_WHEELER";
    const fuelEfficient = input.fuel_efficient === true;
    if (fuelEfficient && (!road || via.length > 0)) {
      return yield* new CannotCombine({
        reason:
          "Google offers the fuel-efficient route by car or motorbike only, and without stops in between.",
      });
    }
    // Tolls are on the road; other modes have none to price.
    const tolls = input.tolls === true && road;
    const answer = yield* routes
      .send({
        account: input.account,
        body: given({
          arrivalTime: input.arrival_time,
          computeAlternativeRoutes: input.alternatives,
          departureTime: input.departure_time,
          destination: googleWaypoint(input.destination),
          extraComputations: tolls ? ["TOLLS"] : undefined,
          intermediates: via.length === 0 ? undefined : via.map(googleWaypoint),
          languageCode: language,
          origin: googleWaypoint(input.origin),
          requestedReferenceRoutes: fuelEfficient
            ? ["FUEL_EFFICIENT"]
            : undefined,
          routeModifiers:
            avoid === undefined
              ? undefined
              : given({
                  avoidFerries: avoid.ferries,
                  avoidHighways: avoid.highways,
                  avoidTolls: avoid.tolls,
                }),
          // Google computes the fuel-efficient route only with its traffic-optimal routing.
          routingPreference: fuelEfficient
            ? "TRAFFIC_AWARE_OPTIMAL"
            : routingOf(input.traffic, mode),
          travelMode: mode,
          units,
        }),
        method: "POST",
        path: "/directions/v2:computeRoutes",
        reads: true,
        query: {
          fields: routeFields({
            steps: input.steps ?? false,
            tolls,
            transit: mode === "TRANSIT",
          }),
        },
      })
      .pipe(routes.as(GoogleRoutes));
    const found = (answer.routes ?? []).map(routeOf);
    log.set({ google_maps: { mode, routes: found.length, via: via.length } });
    // Where the first route met each stop: a leg starts at its stop, and the last one ends at the
    // destination.
    const legs = found[0]?.legs ?? [];
    const met = [...legs.map((leg) => leg.start), legs.at(-1)?.end];
    return {
      google_maps_url: mapsUrl(
        [input.origin, ...via, input.destination],
        met,
        mode
      ),
      routes: found,
    };
  })
);

const matrixStop = (waypoint: Waypoint) => ({
  waypoint: googleWaypoint(waypoint),
});

export const routeMatrixLive = implement(routeMatrix, (input) =>
  Effect.gen(function* routeMatrixHandler() {
    const log = yield* EvlogLogger;
    const { language, units } = yield* localeFor(input);
    const mode = input.mode ?? "DRIVE";
    const asked = input.origins.length * input.destinations.length;
    const { matrixTripsMost } = yield* settings.get;
    const most =
      mode === "TRANSIT"
        ? Math.min(matrixTripsMost, MOST_TRANSIT_TRIPS)
        : matrixTripsMost;
    if (asked > most) {
      return yield* new TooManyTrips({ asked, most });
    }
    const answer = yield* routes
      .send({
        account: input.account,
        body: given({
          departureTime: input.departure_time,
          destinations: input.destinations.map(matrixStop),
          languageCode: language,
          origins: input.origins.map(matrixStop),
          routingPreference: routingOf(input.traffic, mode),
          travelMode: mode,
          units,
        }),
        method: "POST",
        path: "/distanceMatrix/v2:computeRouteMatrix",
        reads: true,
        query: { fields: MATRIX_FIELDS },
      })
      .pipe(routes.as(GoogleTrips));
    const trips = answer
      .map((trip) => {
        // A status other than OK means Google could not work the trip out, as for an address it
        // could not find; that is not the same as there being no way.
        const failed = (trip.status?.code ?? 0) !== 0;
        const found = !failed && trip.condition === "ROUTE_EXISTS";
        return {
          destination: trip.destinationIndex ?? 0,
          found,
          origin: trip.originIndex ?? 0,
          ...(found
            ? {
                distance_meters: trip.distanceMeters ?? 0,
                duration_seconds: secondsOf(trip.duration),
              }
            : {}),
          ...(failed
            ? {
                error:
                  trip.status?.message ??
                  "Google could not work this trip out.",
              }
            : {}),
        };
      })
      // Google answers in the order it finishes; callers read them origin by origin.
      .toSorted((a, b) => a.origin - b.origin || a.destination - b.destination);
    log.set({
      google_maps: {
        found: trips.filter((trip) => trip.found).length,
        mode,
        trips: trips.length,
      },
    });
    return { trips };
  })
);
