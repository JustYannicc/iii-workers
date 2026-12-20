import assert from "node:assert/strict";

import { refusedWith } from "connect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import { geocode, reverseGeocode, ServiceRefused } from "../src/contracts.ts";
import { geocoding, places } from "../src/service.ts";
import { maps } from "./harness.ts";

const LOUVRE = {
  formatted_address: "Rue de Rivoli, 75001 Paris, France",
  geometry: {
    location: { lat: 48.86061, lng: 2.33764 },
    location_type: "ROOFTOP",
    viewport: { dropped: true },
  },
  place_id: "ChIJx",
  types: ["street_address"],
};

test("geocoding asks the Geocoding host with the settings' language and region, and keeps the contract's fields", async () => {
  const { run, sent } = maps({
    body: { results: [LOUVRE], status: "OK" },
    status: 200,
  });
  const result = await run(
    call(geocode, { account: "work", address: "Rue de Rivoli, Paris" })
  );
  assert.deepEqual(sent, [
    {
      account: "work",
      method: "GET",
      path: "/maps/api/geocode/json",
      query: { address: "Rue de Rivoli, Paris", language: "en", region: "fr" },
      service: "google-maps-geocoding",
    },
  ]);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    results: [
      {
        address: "Rue de Rivoli, 75001 Paris, France",
        location: { latitude: 48.86061, longitude: 2.33764 },
        partial_match: false,
        place_id: "ChIJx",
        precision: "ROOFTOP",
        types: ["street_address"],
      },
    ],
  });
});

test("a call's own language wins, and an empty region setting sends none", async () => {
  const { run, sent } = maps(
    { body: { status: "ZERO_RESULTS" }, status: 200 },
    { language: "en", region: "", units: "METRIC" }
  );
  const result = await run(
    call(geocode, { address: "nowhere at all", language: "de" })
  );
  assert.deepEqual(sent[0]?.query, {
    address: "nowhere at all",
    language: "de",
  });
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { results: [] });
});

test("a refusal inside a 200 answer reaches the caller as ServiceRefused with Google's status as its code", async () => {
  const { run } = maps({
    body: {
      error_message: "This API project is not authorized to use this API.",
      results: [],
      status: "REQUEST_DENIED",
    },
    status: 200,
  });
  const result = await run(call(geocode, { address: "Paris" }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceRefused
  );
  assert.deepEqual(refusedWith(result.failure), {
    code: "REQUEST_DENIED",
    status: 200,
  });
  // Google's words may echo what was asked: they are not passed on.
  assert.ok(!result.failure.message.includes("not authorized"));
});

test("reverse geocoding sends the point as latlng", async () => {
  const { run, sent } = maps({
    body: { results: [LOUVRE], status: "OK" },
    status: 200,
  });
  const result = await run(
    call(reverseGeocode, { latitude: 48.86061, longitude: 2.33764 })
  );
  assert.deepEqual(sent[0]?.query, {
    language: "en",
    latlng: "48.86061,2.33764",
  });
  assert.ok(result._tag === "Success");
  assert.equal(result.success.results[0]?.place_id, "ChIJx");
});

test("Google's own trouble in a 200 answer is ServiceUnavailable, worth asking again", async () => {
  const { run } = maps({ body: { status: "UNKNOWN_ERROR" }, status: 200 });
  const result = await run(call(geocode, { address: "Paris" }));
  assert.ok(
    result._tag === "Failure" && result.failure._tag === "ServiceUnavailable"
  );
});

test("Google Maps declares the key checks for Geocoding and Places", () => {
  assert.deepEqual(geocoding.service.api.key_check?.paths, [
    "/maps/api/geocode/json",
  ]);
  assert.deepEqual(geocoding.service.api.key_check?.accepted, {
    field: "status",
    values: ["OK", "ZERO_RESULTS"],
  });
  assert.deepEqual(geocoding.service.api.token_refused, {
    field: "status",
    values: ["REQUEST_DENIED"],
  });
  assert.deepEqual(places.service.api.key_check?.refused, [400, 403]);
  assert.ok(
    places.service.api.key_check?.paths.includes("/v1/places:searchText")
  );
});
