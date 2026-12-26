// Where Google Maps Platform lives and how its key is sent. Its APIs sit on a host each, and connect
// sends a credential to one origin per service, so Google Maps is a suite of five services that
// share one key: the key is linked for each, and every service uses it.
// Connect's README explains each field.
import { defineService, googleErrors } from "connect/service";
import type { Service } from "connect/service";

// A Maps Platform API key, sent as the `key` query parameter: the one way every Maps host
// takes it. No request says whose a key is; Places' check below shows that one works.
const auth = { in: "query", name: "key", type: "api_key" } as const;
const suite = { id: "google-maps", name: "Google Maps" };

// Where a person gets the key, for connect's Connections page: one key links every
// service of the suite.
const connecting = {
  key_from: {
    how: "In Google Cloud, a project with billing: enable Places API (New), Geocoding API, Routes API, Weather API and Air Quality API, then Credentials, Create credentials, API key. Google asks for at least one API restriction: select those five. You can add more to the same key later.",
    url: "https://console.cloud.google.com/google/maps-apis/credentials",
  },
};

const mapsService = (
  id: string,
  name: string,
  base_url: string,
  check: Omit<Service["api"], "base_url">
): Service => ({
  // Google counts per project, and no answer says what is left or what a call was billed.
  api: {
    base_url,
    limits: {
      headers: [],
      published:
        "limits the requests a minute of each kind of call for the whole project",
    },
    ...check,
  },
  auth,
  connecting,
  // Places, Routes, Weather and Air Quality refuse as every Google API does; Geocoding answers 200
  // and says why in its own status (src/geocoding.ts).
  errors: googleErrors,
  id,
  name,
  suite,
  // Each service adds the reads it answers itself: an account can have the others off.
  vendor_sites: ["maps.google.com", "www.google.com/maps"],
});

// Google returns these messages with and without a machine-readable reason.
const invalidKeyMessages = [
  "API key not valid",
  "API key not valid.",
  "API key not valid. Please pass a valid API key.",
  "The provided API key is invalid.",
];

/** Geocoding, on Google Maps' web service host. */
export const geocoding = defineService({
  ...mapsService(
    "google-maps-geocoding",
    "Google Maps Geocoding",
    "https://maps.googleapis.com",
    // https://developers.google.com/maps/documentation/geocoding/requests-geocoding
    {
      key_check: {
        paths: ["/maps/api/geocode/json"],
        accepted: { field: "status", values: ["OK", "ZERO_RESULTS"] },
        // Google's "REQUEST_DENIED" only "indicates that your request was denied."
        // The optional error_message identifies the cause. Without it the key is unproven.
        // https://developers.google.com/maps/documentation/geocoding/requests-geocoding#ErrorMessages
        refused: [
          {
            field: "error_message",
            values: invalidKeyMessages,
            when: { field: "status", values: ["REQUEST_DENIED"] },
          },
        ],
      },
    }
  ),
  vendor_reads: ["google-maps::addresses::geocode"],
});

/** Places API (New). */
export const places = defineService({
  ...mapsService(
    "google-maps-places",
    "Google Maps Places",
    "https://places.googleapis.com",
    {
      // A place's own id and nothing else of it, the one Maps request Google does not limit or
      // charge for: Place Details Essentials (IDs Only). One key serves the whole suite, so this
      // proves it for all five.
      // https://developers.google.com/maps/billing-and-pricing/pricing
      check: {
        path: "/v1/places/ChIJj61dQgK6j4AR4GeTYWZsKWw",
        query: { fields: "id" },
      },
      key_check: {
        paths: [
          "/v1/places:searchText",
          "/v1/places:searchNearby",
          "/v1/places:autocomplete",
          "/v1/places/{id}",
        ],
        // "All error responses must include an ErrorInfo within details." https://google.aip.dev/193
        // Google uses "reason": "API_KEY_INVALID" for an invalid key.
        // https://github.com/googleapis/googleapis/blob/master/google/api/error_reason.proto
        refused: [
          { field: "error.details[].reason", values: ["API_KEY_INVALID"] },
          { field: "error.message", values: invalidKeyMessages },
        ],
      },
    }
  ),
  vendor_reads: ["google-maps::places::search", "google-maps::places::nearby"],
});

/** Routes API. */
export const routes = defineService({
  ...mapsService(
    "google-maps-routes",
    "Google Maps Routes",
    "https://routes.googleapis.com",
    {
      key_check: {
        paths: [
          "/directions/v2:computeRoutes",
          "/distanceMatrix/v2:computeRouteMatrix",
        ],
      },
    }
  ),
  vendor_reads: ["google-maps::routes::compute"],
});

/** Weather API. */
export const weather = defineService({
  ...mapsService(
    "google-maps-weather",
    "Google Maps Weather",
    "https://weather.googleapis.com",
    { key_check: { paths: ["/v1/currentConditions:lookup"] } }
  ),
  vendor_reads: ["google-maps::weather::current"],
});

/** Air Quality API. */
export const airQuality = defineService({
  ...mapsService(
    "google-maps-air-quality",
    "Google Maps Air Quality",
    "https://airquality.googleapis.com",
    { key_check: { paths: ["/v1/currentConditions:lookup"] } }
  ),
  vendor_reads: ["google-maps::air-quality::current"],
});
