// Where Google Maps Platform lives and how its key is sent. Its APIs sit on a host each, and connect
// sends a credential to one origin per service, so Google Maps is a suite of five services that
// share one key: the key is linked for each, and every service uses it.
// Connect's README explains each field.
import { defineService, googleErrors } from "connect/service";
import type { Service } from "connect/service";

// A Maps Platform API key, sent as the `key` query parameter: the one way every Maps host
// takes it. There is no request that says whose a key is, so a key is linked untested.
const auth = { in: "query", name: "key", type: "api_key" } as const;
const suite = { id: "google-maps", name: "Google Maps" };

// Where a person gets the key, for connect's Connections page: one key, restricted to the five
// APIs, links every service of the suite.
const connecting = {
  key_from: {
    how: "In Google Cloud, a project with billing: enable Places API (New), Geocoding API, Routes API, Weather API and Air Quality API, then Credentials, Create credentials, API key, restricted to those five.",
    url: "https://console.cloud.google.com/google/maps-apis/credentials",
  },
};

const mapsService = (id: string, name: string, base_url: string): Service => ({
  api: { base_url },
  auth,
  connecting,
  // Places, Routes, Weather and Air Quality refuse as every Google API does; Geocoding answers 200
  // and says why in its own status (src/geocoding.ts).
  errors: googleErrors,
  id,
  name,
  suite,
});

/** Geocoding, on Google Maps' web service host. */
export const geocoding = defineService(
  mapsService(
    "google-maps-geocoding",
    "Google Maps Geocoding",
    "https://maps.googleapis.com"
  )
);

/** Places API (New). */
export const places = defineService(
  mapsService(
    "google-maps-places",
    "Google Maps Places",
    "https://places.googleapis.com"
  )
);

/** Routes API. */
export const routes = defineService(
  mapsService(
    "google-maps-routes",
    "Google Maps Routes",
    "https://routes.googleapis.com"
  )
);

/** Weather API. */
export const weather = defineService(
  mapsService(
    "google-maps-weather",
    "Google Maps Weather",
    "https://weather.googleapis.com"
  )
);

/** Air Quality API. */
export const airQuality = defineService(
  mapsService(
    "google-maps-air-quality",
    "Google Maps Air Quality",
    "https://airquality.googleapis.com"
  )
);
