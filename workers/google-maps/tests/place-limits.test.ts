import assert from "node:assert/strict";

import { call } from "iii-effect";
import { test } from "vitest";

import { nearbyPlaces, placePhotos } from "../src/contracts.ts";
import { maps } from "./harness.ts";

const circle = { latitude: 48.86, longitude: 2.34, radius_meters: 500 };

for (const count of [19, 20]) {
  test(`nearby reports whether ${count} places filled Google's default list`, async () => {
    const places = Array.from({ length: count }, (_, i) => ({
      id: `place${i}`,
    }));
    const { run } = maps({ body: { places }, status: 200 });
    const result = await run(call(nearbyPlaces, circle));
    assert.ok(result._tag === "Success");
    assert.equal(result.success.possibly_more, count === 20);
  });
}

test("nearby uses the requested limit when it is smaller", async () => {
  const { run } = maps({ body: { places: [{ id: "one" }] }, status: 200 });
  const result = await run(call(nearbyPlaces, { ...circle, limit: 1 }));
  assert.ok(result._tag === "Success");
  assert.equal(result.success.possibly_more, true);
});

test("photos count unreadable names and those beyond the limit separately", async () => {
  const photos = Array.from({ length: 8 }, (_, i) => ({
    name: `places/one/photos/p${i}`,
  }));
  const { run, sent } = maps((asked) =>
    asked.path.endsWith("/media")
      ? { body: { photoUri: "https://example.com/photo" }, status: 200 }
      : { body: { photos: [{ name: "bad" }, {}, ...photos] }, status: 200 }
  );
  const result = await run(call(placePhotos, { id: "one" }));
  assert.ok(result._tag === "Success");
  assert.equal(result.success.photos.length, 3);
  assert.equal(result.success.cut_off, 5);
  assert.equal(result.success.unreadable, 2);
  assert.equal(result.success.possibly_more, true);
  assert.equal(sent.length, 4);
});

test("filling the requested photo limit alone says nothing about Google's ceiling", async () => {
  const { run } = maps((asked) =>
    asked.path.endsWith("/media")
      ? { body: { photoUri: "https://example.com/photo" }, status: 200 }
      : { body: { photos: [{ name: "places/one/photos/p1" }] }, status: 200 }
  );
  const result = await run(call(placePhotos, { id: "one", limit: 1 }));
  assert.ok(result._tag === "Success");
  assert.equal(result.success.cut_off, 0);
  assert.equal(result.success.unreadable, 0);
  assert.equal(result.success.possibly_more, false);
});
