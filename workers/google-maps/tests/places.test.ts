import assert from "node:assert/strict";

import { refusedWith } from "connect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import { getPlace, searchPlaces, ServiceRefused } from "../src/contracts.ts";
import { SEARCH_FIELDS } from "../src/google-places.ts";
import { maps } from "./harness.ts";

const PLACE = {
  businessStatus: "OPERATIONAL",
  displayName: { languageCode: "de", text: "Musée du Louvre" },
  formattedAddress: "Rue de Rivoli, 75001 Paris, France",
  googleMapsUri: "https://maps.google.com/?cid=1",
  id: "ChIJk",
  location: { latitude: 48.86061, longitude: 2.33764 },
  primaryTypeDisplayName: { languageCode: "en", text: "Art museum" },
  types: ["art_gallery", "museum"],
};

test("a search names its fields in the query, leans towards the point, and keeps the contract's fields", async () => {
  const { run, sent } = maps({
    body: { nextPageToken: "next", places: [PLACE] },
    status: 200,
  });
  const result = await run(
    call(searchPlaces, {
      limit: 5,
      near: { latitude: 48.86, longitude: 2.34, radius_meters: 2000 },
      open_now: true,
      query: "art museum",
    })
  );
  assert.deepEqual(sent, [
    {
      body: {
        languageCode: "en",
        locationBias: {
          circle: {
            center: { latitude: 48.86, longitude: 2.34 },
            radius: 2000,
          },
        },
        openNow: true,
        pageSize: 5,
        regionCode: "fr",
        textQuery: "art museum",
      },
      method: "POST",
      path: "/v1/places:searchText",
      query: { fields: SEARCH_FIELDS },
      service: "google-maps-places",
    },
  ]);
  assert.ok(SEARCH_FIELDS.split(",").every((field) => !field.includes(" ")));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    next_page_token: "next",
    places: [
      {
        address: "Rue de Rivoli, 75001 Paris, France",
        business_status: "OPERATIONAL",
        google_maps_url: "https://maps.google.com/?cid=1",
        id: "ChIJk",
        kind: "Art museum",
        location: { latitude: 48.86061, longitude: 2.33764 },
        name: "Musée du Louvre",
        types: ["art_gallery", "museum"],
      },
    ],
  });
});

test("a search that finds nothing is an empty list", async () => {
  const { run } = maps({ body: {}, status: 200 });
  const result = await run(call(searchPlaces, { query: "nothing here" }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { places: [] });
});

test("a place's details come from its own address with the detail fields", async () => {
  const { run, sent } = maps({
    body: {
      ...PLACE,
      currentOpeningHours: { openNow: false },
      internationalPhoneNumber: "+33 1 40 20 50 50",
      rating: 4.6,
      regularOpeningHours: { weekdayDescriptions: ["Monday: Closed"] },
      userRatingCount: 12_345,
      websiteUri: "https://www.louvre.fr/",
    },
    status: 200,
  });
  const result = await run(
    call(getPlace, { account: "work", id: "ChIJk", language: "de" })
  );
  assert.equal(sent[0]?.path, "/v1/places/ChIJk");
  assert.equal(sent[0]?.method, "GET");
  assert.equal(sent[0]?.query?.languageCode, "de");
  assert.match(sent[0]?.query?.fields ?? "", /rating,userRatingCount/u);
  assert.ok(result._tag === "Success");
  assert.equal(result.success.name, "Musée du Louvre");
  assert.equal(result.success.open_now, false);
  assert.deepEqual(result.success.opening_hours, ["Monday: Closed"]);
  assert.equal(result.success.rating_count, 12_345);
  assert.equal(result.success.phone, "+33 1 40 20 50 50");
});

test("a place id that could leave its path is refused before anything is sent", async () => {
  const { run, sent } = maps({ body: PLACE, status: 200 });
  const result = await run(call(getPlace, { id: "../v1/other" }));
  assert.equal(result._tag, "Failure");
  assert.deepEqual(sent, []);
});

test("Google's refusal reaches the caller with its status and Google's code, not its message", async () => {
  const { run } = maps({
    body: {
      error: {
        code: 403,
        message: "Places API (New) has not been used in project 1 before.",
        status: "PERMISSION_DENIED",
      },
    },
    status: 403,
  });
  const result = await run(call(searchPlaces, { query: "coffee" }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceRefused
  );
  assert.deepEqual(refusedWith(result.failure), {
    code: "PERMISSION_DENIED",
    status: 403,
  });
  assert.ok(!result.failure.message.includes("has not been used"));
});

test("hours without openNow mean closed, and no hours at all mean unknown", async () => {
  const closed = maps({
    body: { ...PLACE, currentOpeningHours: {} },
    status: 200,
  });
  const shut = await closed.run(call(getPlace, { id: "ChIJk" }));
  assert.ok(shut._tag === "Success");
  assert.equal(shut.success.open_now, false);
  const unknown = maps({ body: PLACE, status: 200 });
  const blank = await unknown.run(call(getPlace, { id: "ChIJk" }));
  assert.ok(blank._tag === "Success");
  assert.equal("open_now" in blank.success, false);
});

test("searching along a route sends the route's polyline", async () => {
  const { run, sent } = maps({ body: {}, status: 200 });
  await run(call(searchPlaces, { along_route: "abc", query: "petrol" }));
  const body = sent[0]?.body;
  assert.ok(typeof body === "object" && body !== null);
  assert.deepEqual(
    "searchAlongRouteParameters" in body
      ? body.searchAlongRouteParameters
      : undefined,
    { polyline: { encodedPolyline: "abc" } }
  );
});
