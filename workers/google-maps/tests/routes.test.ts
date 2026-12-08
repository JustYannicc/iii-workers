import assert from "node:assert/strict";
import { test } from "node:test";

import { call } from "iii-effect";

import {
  CannotCombine,
  computeRoute,
  NeedsAnotherRoute,
} from "../src/contracts.ts";
import { routeFields, secondsOf } from "../src/google-routes.ts";
import { mapsUrl } from "../src/links.ts";
import { maps } from "./harness.ts";

const point = (latitude: number, longitude: number) => ({
  latLng: { latitude, longitude },
});

const ANSWER = {
  routes: [
    {
      description: "A6",
      distanceMeters: 125_000,
      duration: "5400s",
      legs: [
        {
          distanceMeters: 60_000,
          duration: "2700s",
          endLocation: point(47.32, 5.04),
          startLocation: point(48.86, 2.34),
          steps: [
            {
              distanceMeters: 400,
              navigationInstruction: {
                instructions: "Head north",
                maneuver: "DEPART",
              },
              staticDuration: "60s",
            },
          ],
        },
        {
          distanceMeters: 65_000,
          duration: "2700s",
          endLocation: point(45.76, 4.84),
          startLocation: point(47.32, 5.04),
        },
      ],
      polyline: { encodedPolyline: "abc" },
      routeLabels: ["DEFAULT_ROUTE"],
    },
  ],
};

await test("a route is asked of the Routes host with its fields, and comes back in seconds and meters with a Maps link", async () => {
  const { run, sent } = maps({ body: ANSWER, status: 200 });
  const result = await run(
    call(computeRoute, {
      avoid: { tolls: true },
      destination: { latitude: 45.76, longitude: 4.84 },
      origin: { address: "Gare de Lyon" },
      steps: true,
      via: [{ place_id: "ChIJdijon" }],
    })
  );
  assert.deepEqual(sent, [
    {
      body: {
        destination: {
          location: { latLng: { latitude: 45.76, longitude: 4.84 } },
        },
        intermediates: [{ placeId: "ChIJdijon" }],
        languageCode: "en",
        origin: { address: "Gare de Lyon" },
        routeModifiers: { avoidTolls: true },
        travelMode: "DRIVE",
        units: "METRIC",
      },
      method: "POST",
      path: "/directions/v2:computeRoutes",
      query: {
        fields: routeFields({ steps: true, tolls: false, transit: false }),
      },
      service: "google-maps-routes",
    },
  ]);
  assert.ok(result._tag === "Success");
  const [route] = result.success.routes;
  assert.equal(route?.distance_meters, 125_000);
  assert.equal(route?.duration_seconds, 5400);
  assert.equal(route?.legs[1]?.steps.length, 0);
  assert.deepEqual(route?.legs[0]?.steps[0], {
    distance_meters: 400,
    duration_seconds: 60,
    instruction: "Head north",
    maneuver: "DEPART",
  });
  const url = new URL(result.success.google_maps_url);
  assert.equal(url.searchParams.get("origin"), "Gare de Lyon");
  assert.equal(url.searchParams.get("destination"), "45.76,4.84");
  // The stop given by place id is written as where the route met it.
  assert.equal(url.searchParams.get("waypoints"), "47.32,5.04");
  assert.equal(url.searchParams.get("travelmode"), "driving");
});

await test("no route found is an empty list, and the link still opens the trip", async () => {
  const { run } = maps({ body: {}, status: 200 });
  const result = await run(
    call(computeRoute, {
      destination: { place_id: "ChIJb" },
      mode: "TRANSIT",
      origin: { place_id: "ChIJa" },
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.routes, []);
  const url = new URL(result.success.google_maps_url);
  assert.equal(url.searchParams.get("origin_place_id"), "ChIJa");
  assert.equal(url.searchParams.get("destination_place_id"), "ChIJb");
  assert.equal(url.searchParams.get("travelmode"), "transit");
});

await test("more than ten stops is refused before anything is sent", async () => {
  const { run, sent } = maps({ body: ANSWER, status: 200 });
  const result = await run(
    call(computeRoute, {
      destination: { address: "Lyon" },
      origin: { address: "Paris" },
      via: Array.from({ length: 11 }, () => ({ address: "Dijon" })),
    })
  );
  assert.equal(result._tag, "Failure");
  assert.deepEqual(sent, []);
});

await test("durations read as whole seconds", () => {
  assert.equal(secondsOf("754s"), 754);
  assert.equal(secondsOf("1.6s"), 2);
  assert.equal(secondsOf(undefined), 0);
});

await test("a link without stops in between has no waypoints", () => {
  const url = new URL(
    mapsUrl(
      [{ address: "A" }, { latitude: 1, longitude: 2 }],
      [undefined, undefined],
      "WALK"
    )
  );
  assert.equal(url.searchParams.get("waypoints"), null);
  assert.equal(url.searchParams.get("destination"), "1,2");
  assert.equal(url.searchParams.get("travelmode"), "walking");
});

await test("steps are left out of the field mask unless asked for", async () => {
  const { run, sent } = maps({ body: ANSWER, status: 200 });
  await run(
    call(computeRoute, {
      destination: { address: "Lyon" },
      origin: { address: "Paris" },
    })
  );
  assert.equal(
    sent[0]?.query?.fields,
    routeFields({ steps: false, tolls: false, transit: false })
  );
  assert.doesNotMatch(
    routeFields({ steps: false, tolls: false, transit: false }),
    /steps/u
  );
  assert.match(
    routeFields({ steps: true, tolls: false, transit: false }),
    /routes\.legs\.steps\.navigationInstruction/u
  );
});

await test("arriving by a time is Google's for transit only; for a drive the call names the browser route", async () => {
  const { run, sent } = maps({ body: {}, status: 200 });
  const result = await run(
    call(computeRoute, {
      arrival_time: "2026-12-24T08:00:00Z",
      destination: { address: "Lyon" },
      origin: { address: "Paris" },
    })
  );
  assert.deepEqual(sent, []);
  assert.ok(
    result._tag === "Failure" && result.failure instanceof NeedsAnotherRoute
  );
});

await test("tolls, fares, labels and transit lines come back when asked", async () => {
  const { run, sent } = maps({
    body: {
      routes: [
        {
          legs: [
            {
              steps: [
                {
                  transitDetails: {
                    headsign: "Lyon",
                    stopCount: 3,
                    stopDetails: {
                      arrivalStop: { name: "Lyon" },
                      departureStop: { name: "Gare de Lyon" },
                    },
                    transitLine: { name: "TGV inOui", nameShort: "TGV" },
                  },
                },
              ],
            },
          ],
          routeLabels: ["DEFAULT_ROUTE"],
          travelAdvisory: {
            tollInfo: {
              estimatedPrice: [
                { currencyCode: "EUR", units: "12", nanos: 500_000_000 },
              ],
            },
            transitFare: { currencyCode: "EUR", units: "56" },
          },
        },
      ],
    },
    status: 200,
  });
  const result = await run(
    call(computeRoute, {
      destination: { address: "Lyon" },
      mode: "TRANSIT",
      origin: { address: "Gare de Lyon" },
      steps: true,
      tolls: true,
    })
  );
  const fields = sent[0]?.query?.fields ?? "";
  assert.match(fields, /transitDetails\.transitLine\.nameShort/u);
  assert.match(fields, /travelAdvisory\.transitFare/u);
  // Transit has no tolls, so none are asked for even with tolls set.
  assert.doesNotMatch(fields, /travelAdvisory\.tollInfo/u);
  assert.ok(result._tag === "Success");
  const [route] = result.success.routes;
  assert.deepEqual(route?.labels, ["DEFAULT_ROUTE"]);
  assert.deepEqual(route?.fare, { currency: "EUR", price: 56 });
  assert.deepEqual(route?.tolls, [{ currency: "EUR", price: 12.5 }]);
  assert.deepEqual(route?.legs[0]?.steps[0]?.transit, {
    arrival_stop: "Lyon",
    departure_stop: "Gare de Lyon",
    headsign: "Lyon",
    line: "TGV",
    stops: 3,
  });
});

await test("a fuel-efficient route asks for Google's traffic-optimal routing, by road only and without stops", async () => {
  const { run, sent } = maps({ body: {}, status: 200 });
  await run(
    call(computeRoute, {
      destination: { address: "Lyon" },
      fuel_efficient: true,
      origin: { address: "Paris" },
    })
  );
  const body = sent[0]?.body;
  assert.ok(typeof body === "object" && body !== null);
  assert.equal(
    "routingPreference" in body ? body.routingPreference : undefined,
    "TRAFFIC_AWARE_OPTIMAL"
  );
  assert.deepEqual(
    "requestedReferenceRoutes" in body
      ? body.requestedReferenceRoutes
      : undefined,
    ["FUEL_EFFICIENT"]
  );
  const walking = await run(
    call(computeRoute, {
      destination: { address: "Lyon" },
      fuel_efficient: true,
      mode: "WALK",
      origin: { address: "Paris" },
    })
  );
  assert.ok(
    walking._tag === "Failure" && walking.failure instanceof CannotCombine
  );
  assert.equal(sent.length, 1);
});

await test("tolls are asked for only by road", async () => {
  const { run, sent } = maps({ body: {}, status: 200 });
  await run(
    call(computeRoute, {
      destination: { address: "Lyon" },
      mode: "BICYCLE",
      origin: { address: "Paris" },
      tolls: true,
    })
  );
  const body = sent[0]?.body;
  assert.ok(typeof body === "object" && body !== null);
  assert.equal("extraComputations" in body, false);
  assert.doesNotMatch(sent[0]?.query?.fields ?? "", /tollInfo/u);
});

await test("tolls are asked for by car", async () => {
  const { run, sent } = maps({ body: {}, status: 200 });
  await run(
    call(computeRoute, {
      destination: { address: "Lyon" },
      origin: { address: "Paris" },
      tolls: true,
    })
  );
  const body = sent[0]?.body;
  assert.ok(typeof body === "object" && body !== null);
  assert.deepEqual(
    "extraComputations" in body ? body.extraComputations : undefined,
    ["TOLLS"]
  );
  assert.match(sent[0]?.query?.fields ?? "", /travelAdvisory\.tollInfo/u);
});
