// Google Maps links: maps.google.com's documented URLs, which open the app or the site on a trip or
// in Street View. They need no key and make no call.
import { Effect } from "effect";
import { implement } from "iii-effect";

import { streetView } from "./contracts.ts";
import type { Location, TravelMode, Waypoint } from "./contracts.ts";

const MAPS_MODE: Record<TravelMode, string> = {
  BICYCLE: "bicycling",
  DRIVE: "driving",
  TRANSIT: "transit",
  TWO_WHEELER: "two-wheeler",
  WALK: "walking",
};

/**
 * The trip as a Google Maps link (maps.google.com's documented `dir` address), which needs no key.
 * A link names a place id beside a name or a point, so a stop given by place id is written as the
 * point the route found for it.
 */
export const mapsUrl = (
  stops: readonly Waypoint[],
  found: readonly (Location | undefined)[],
  mode: TravelMode
) => {
  const text = (stop: Waypoint, index: number) => {
    if ("address" in stop) {
      return stop.address;
    }
    if ("place_id" in stop) {
      const point = found[index];
      // No route came back to say where it is: the id itself still opens Maps on the trip.
      return point === undefined
        ? stop.place_id
        : `${point.latitude},${point.longitude}`;
    }
    return `${stop.latitude},${stop.longitude}`;
  };
  const url = new URL("https://www.google.com/maps/dir/");
  url.searchParams.set("api", "1");
  const last = stops.length - 1;
  const [origin] = stops;
  const destination = stops[last];
  if (origin !== undefined && destination !== undefined) {
    url.searchParams.set("origin", text(origin, 0));
    url.searchParams.set("destination", text(destination, last));
    if ("place_id" in origin) {
      url.searchParams.set("origin_place_id", origin.place_id);
    }
    if ("place_id" in destination) {
      url.searchParams.set("destination_place_id", destination.place_id);
    }
  }
  url.searchParams.set("travelmode", MAPS_MODE[mode]);
  const via = stops.slice(1, -1).map((stop, index) => text(stop, index + 1));
  if (via.length > 0) {
    url.searchParams.set("waypoints", via.join("|"));
  }
  return url.href;
};

export const streetViewLive = implement(streetView, (input) =>
  Effect.sync(() => {
    const url = new URL("https://www.google.com/maps/@");
    url.searchParams.set("api", "1");
    url.searchParams.set("map_action", "pano");
    url.searchParams.set("viewpoint", `${input.latitude},${input.longitude}`);
    if (input.heading !== undefined) {
      url.searchParams.set("heading", String(input.heading));
    }
    return { google_maps_url: url.href };
  })
);
