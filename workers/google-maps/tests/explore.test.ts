// Nearby, suggestions, reviews, photos, the matrix, Street View, weather and air quality.
import assert from "node:assert/strict";

import { call } from "iii-effect";
import { test } from "vitest";

import {
  TooManyTrips,
  autocomplete,
  currentAirQuality,
  currentWeather,
  getPlace,
  nearbyPlaces,
  placePhotos,
  placeReviews,
  routeMatrix,
  streetView,
} from "../src/contracts.ts";
import { NEARBY_FIELDS } from "../src/google-places.ts";
import { MATRIX_FIELDS } from "../src/google-routes.ts";
import { REVIEW_FIELDS } from "../src/place-media.ts";
import { maps } from "./harness.ts";

const many = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ address: `Stop ${i}` }));

test("nearby looks only inside the circle, for the kinds asked", async () => {
  const { run, sent } = maps({
    body: { places: [{ displayName: { text: "Café" }, id: "ChIJc" }] },
    status: 200,
  });
  const result = await run(
    call(nearbyPlaces, {
      kinds: ["cafe"],
      latitude: 48.86,
      longitude: 2.34,
      order: "DISTANCE",
      radius_meters: 500,
    })
  );
  assert.deepEqual(sent[0], {
    body: {
      includedTypes: ["cafe"],
      languageCode: "en",
      locationRestriction: {
        circle: { center: { latitude: 48.86, longitude: 2.34 }, radius: 500 },
      },
      rankPreference: "DISTANCE",
      regionCode: "fr",
    },
    method: "POST",
    path: "/v1/places:searchNearby",
    query: { fields: NEARBY_FIELDS },
    service: "google-maps-places",
  });
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.places, [
    { id: "ChIJc", name: "Café", types: [] },
  ]);
});

test("suggestions keep places with their ids and searches as text", async () => {
  const { run, sent } = maps({
    body: {
      suggestions: [
        {
          placePrediction: {
            placeId: "ChIJk",
            structuredFormat: {
              mainText: { text: "Louvre" },
              secondaryText: { text: "Paris" },
            },
            text: { text: "Louvre, Paris" },
          },
        },
        { queryPrediction: { text: { text: "louvre cafe" } } },
      ],
    },
    status: 200,
  });
  const result = await run(call(autocomplete, { text: "louv" }));
  assert.equal(sent[0]?.path, "/v1/places:autocomplete");
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.suggestions, [
    { place_id: "ChIJk", secondary: "Paris", text: "Louvre" },
    { text: "louvre cafe" },
  ]);
});

test("details carry local time, chargers and fuel prices", async () => {
  const { run } = maps({
    body: {
      evChargeOptions: {
        connectorAggregation: [
          { availableCount: 2, count: 4, maxChargeRateKw: 150, type: "CCS" },
        ],
      },
      fuelOptions: {
        fuelPrices: [
          {
            price: { currencyCode: "EUR", nanos: 890_000_000, units: "1" },
            type: "E10",
          },
          { type: "DIESEL" },
        ],
      },
      id: "ChIJe",
      utcOffsetMinutes: 60,
    },
    status: 200,
  });
  const result = await run(call(getPlace, { energy: true, id: "ChIJe" }));
  assert.ok(result._tag === "Success");
  assert.equal(result.success.utc_offset_minutes, 60);
  assert.deepEqual(result.success.ev_chargers, [
    { available: 2, count: 4, max_kw: 150, type: "CCS" },
  ]);
  assert.deepEqual(result.success.fuel_prices, [
    { currency: "EUR", price: 1.89, type: "E10" },
  ]);
});

test("reviews ask only for the review fields", async () => {
  const { run, sent } = maps({
    body: {
      rating: 4.5,
      reviews: [
        {
          authorAttribution: { displayName: "Ada" },
          rating: 5,
          relativePublishTimeDescription: "a week ago",
          text: { text: "Lovely." },
        },
      ],
      userRatingCount: 10,
    },
    status: 200,
  });
  const result = await run(call(placeReviews, { id: "ChIJk" }));
  assert.equal(sent[0]?.query?.fields, REVIEW_FIELDS);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    rating: 4.5,
    rating_count: 10,
    reviews: [
      { author: "Ada", rating: 5, text: "Lovely.", when: "a week ago" },
    ],
  });
});

test("photos come back as addresses, one media call each, and odd names are skipped", async () => {
  const { run, sent } = maps((request) =>
    request.path.endsWith("/media")
      ? {
          body: {
            photoUri: `https://lh3.googleusercontent.com/${request.path}`,
          },
          status: 200,
        }
      : {
          body: {
            photos: [
              { name: "places/ChIJk/photos/p1", widthPx: 800 },
              { name: "places/ChIJk/../../x" },
              { name: "places/ChIJk/photos/p2" },
              { name: "places/ChIJk/photos/p3" },
            ],
          },
          status: 200,
        }
  );
  const result = await run(call(placePhotos, { id: "ChIJk", limit: 2 }));
  assert.ok(result._tag === "Success");
  assert.equal(result.success.photos.length, 2);
  assert.equal(result.success.cut_off, 1);
  assert.equal(result.success.unreadable, 1);
  assert.equal(result.success.possibly_more, false);
  assert.deepEqual(
    sent.map((request) => request.path),
    [
      "/v1/places/ChIJk",
      "/v1/places/ChIJk/photos/p1/media",
      "/v1/places/ChIJk/photos/p2/media",
    ]
  );
  assert.equal(sent[1]?.query?.skipHttpRedirect, "true");
  assert.equal(result.success.photos[0]?.width, 800);
});

test("the matrix sorts trips, reads a left-out index as 0, and asks for traffic only by road", async () => {
  const { run, sent } = maps({
    body: [
      {
        condition: "ROUTE_EXISTS",
        destinationIndex: 1,
        distanceMeters: 900,
        duration: "300s",
      },
      { condition: "ROUTE_NOT_FOUND" },
    ],
    status: 200,
  });
  const result = await run(
    call(routeMatrix, {
      destinations: [{ address: "A" }, { address: "B" }],
      mode: "WALK",
      origins: [{ latitude: 1, longitude: 2 }],
      traffic: true,
    })
  );
  assert.equal(sent[0]?.path, "/distanceMatrix/v2:computeRouteMatrix");
  assert.equal(sent[0]?.query?.fields, MATRIX_FIELDS);
  const body = sent[0]?.body;
  assert.ok(typeof body === "object" && body !== null);
  assert.equal("routingPreference" in body, false);
  assert.deepEqual("destinations" in body ? body.destinations : undefined, [
    { waypoint: { address: "A" } },
    { waypoint: { address: "B" } },
  ]);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.trips, [
    { destination: 0, found: false, origin: 0 },
    {
      destination: 1,
      distance_meters: 900,
      duration_seconds: 300,
      found: true,
      origin: 0,
    },
  ]);
});

test("Street View is a link and calls nothing", async () => {
  const { run, sent } = maps({ body: {}, status: 500 });
  const result = await run(
    call(streetView, { heading: 90, latitude: 48.86, longitude: 2.34 })
  );
  assert.deepEqual(sent, []);
  assert.ok(result._tag === "Success");
  const url = new URL(result.success.google_maps_url);
  assert.equal(url.searchParams.get("map_action"), "pano");
  assert.equal(url.searchParams.get("viewpoint"), "48.86,2.34");
  assert.equal(url.searchParams.get("heading"), "90");
});

test("weather is asked of the Weather host in the units setting", async () => {
  const { run, sent } = maps(
    {
      body: {
        temperature: { degrees: 4.5, unit: "CELSIUS" },
        weatherCondition: { description: { text: "Light rain" } },
        wind: {
          direction: { cardinal: "WEST" },
          speed: { unit: "KILOMETERS_PER_HOUR", value: 12 },
        },
      },
      status: 200,
    },
    { language: "en", region: "", units: "IMPERIAL" }
  );
  const result = await run(
    call(currentWeather, { latitude: 48.86, longitude: 2.34 })
  );
  assert.deepEqual(sent[0], {
    method: "GET",
    path: "/v1/currentConditions:lookup",
    query: {
      languageCode: "en",
      "location.latitude": "48.86",
      "location.longitude": "2.34",
      unitsSystem: "IMPERIAL",
    },
    service: "google-maps-weather",
  });
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    condition: "Light rain",
    temperature: 4.5,
    temperature_unit: "CELSIUS",
    wind_direction: "WEST",
    wind_speed: 12,
    wind_unit: "KILOMETERS_PER_HOUR",
  });
});

test("air quality comes with the local index and advice", async () => {
  const { run, sent } = maps({
    body: {
      healthRecommendations: { generalPopulation: "Enjoy the outdoors." },
      indexes: [
        {
          aqi: 80,
          category: "Good air quality",
          code: "uaqi",
          dominantPollutant: "o3",
        },
      ],
    },
    status: 200,
  });
  const result = await run(
    call(currentAirQuality, { latitude: 48.86, longitude: 2.34 })
  );
  assert.equal(sent[0]?.service, "google-maps-air-quality");
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    advice: "Enjoy the outdoors.",
    indexes: [
      {
        aqi: 80,
        category: "Good air quality",
        code: "uaqi",
        dominant_pollutant: "o3",
      },
    ],
  });
});

test("details ask for chargers and fuel only when energy is set", async () => {
  const { run, sent } = maps({ body: { id: "ChIJe" }, status: 200 });
  await run(call(getPlace, { id: "ChIJe" }));
  await run(call(getPlace, { energy: true, id: "ChIJe" }));
  assert.doesNotMatch(sent[0]?.query?.fields ?? "", /evChargeOptions/u);
  assert.match(sent[1]?.query?.fields ?? "", /evChargeOptions,fuelOptions/u);
});

test("a trip Google could not work out says why, and is not called routeless", async () => {
  const { run } = maps({
    body: [{ status: { code: 5, message: "Origin not found." } }],
    status: 200,
  });
  const result = await run(
    call(routeMatrix, {
      destinations: [{ address: "B" }],
      origins: [{ address: "nowhere" }],
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.trips, [
    { destination: 0, error: "Origin not found.", found: false, origin: 0 },
  ]);
});

test("a transit matrix over 100 trips is refused before anything is sent", async () => {
  const { run, sent } = maps({ body: [], status: 200 });
  const result = await run(
    call(routeMatrix, {
      destinations: many(11),
      mode: "TRANSIT",
      origins: many(10),
    })
  );
  assert.deepEqual(sent, []);
  assert.ok(
    result._tag === "Failure" && result.failure instanceof TooManyTrips
  );
});

test.each([
  { mode: "DRIVE", refusedAt: undefined, setting: undefined, trips: 100 },
  { mode: "DRIVE", refusedAt: 100, setting: undefined, trips: 110 },
  { mode: "DRIVE", refusedAt: undefined, setting: 6, trips: 6 },
  { mode: "DRIVE", refusedAt: 6, setting: 6, trips: 7 },
  { mode: "DRIVE", refusedAt: undefined, setting: 250, trips: 110 },
  { mode: "TRANSIT", refusedAt: 100, setting: 250, trips: 110 },
  { mode: "TRANSIT", refusedAt: 6, setting: 6, trips: 7 },
] as const)(
  "a $mode matrix of $trips trips with the setting at $setting is refused at $refusedAt",
  async ({ mode, refusedAt, setting, trips }) => {
    const { run, sent } = maps(
      { body: [], status: 200 },
      setting === undefined ? {} : { matrixTripsMost: setting }
    );
    const origins = trips > 25 ? 10 : 1;
    const result = await run(
      call(routeMatrix, {
        destinations: many(trips / origins),
        mode,
        origins: many(origins),
      })
    );
    assert.equal(sent.length, refusedAt === undefined ? 1 : 0);
    assert.deepEqual(
      result._tag === "Failure" && result.failure instanceof TooManyTrips
        ? {
            asked: result.failure.asked,
            most: result.failure.most,
            split: result.failure.how.startsWith("Split it into matrices"),
          }
        : undefined,
      refusedAt === undefined
        ? undefined
        : { asked: trips, most: refusedAt, split: true }
    );
  }
);

test("nearby refuses a radius of 0, which Google would refuse", async () => {
  const { run, sent } = maps({ body: {}, status: 200 });
  const result = await run(
    call(nearbyPlaces, { latitude: 1, longitude: 2, radius_meters: 0 })
  );
  assert.equal(result._tag, "Failure");
  assert.deepEqual(sent, []);
});
