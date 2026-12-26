// What the writes will be once they can act, and that until then each refuses: nobody is asked and
// nothing is sent. The paid look-ups say what they cost.
import assert from "node:assert/strict";

import { Predicate } from "effect";
import { call } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { asTheGateAsks } from "person-approval/testing";
import { test } from "vitest";

import * as contracts from "../src/contracts.ts";
import { maps } from "./harness.ts";
import { lineOf } from "./lines.ts";

const place_id = "ChIJk";
const location = { latitude: 48.86, longitude: 2.34 };

/** One write as it is called: its mark, and why it failed. */
const tried = async <I, O, E extends Error & { readonly _tag: string }>(
  contract: FunctionSpec<I, O, E>,
  input: I
) => {
  const { run, sent } = maps({ body: {}, status: 200 });
  const result = await run(call(contract, input));
  return {
    id: contract.id,
    mark: contract.onBehalf,
    refused: result._tag === "Failure" ? result.failure._tag : "ran",
    sent: sent.length,
  };
};

const FOR_THEMSELVES = "nobody_else";
const BY_BROWSER = "NeedsAnotherRoute";
const ON_THE_PHONE = "NotPossible";

test("every write is marked, and refuses before anybody is asked or anything is sent", async () => {
  const all = await Promise.all([
    tried(contracts.addSaved, { list: "Want to go", place_id }),
    tried(contracts.removeSaved, { list: "Want to go", place_id }),
    tried(contracts.createList, { name: "Rome" }),
    tried(contracts.setLabel, { address: "1 Main Street", label: "Home" }),
    tried(contracts.shareList, { name: "Rome" }),
    tried(contracts.writeReview, { place_id, rating: 4 }),
    tried(contracts.uploadPhoto, {
      image_url: "https://example.com/a.jpg",
      place_id,
    }),
    tried(contracts.suggestEdit, { change: "Closed on Mondays", place_id }),
    tried(contracts.bookPlace, { place_id, time: "2026-12-29T19:00:00Z" }),
    tried(contracts.startNavigation, { destination: { address: "Louvre" } }),
    tried(contracts.downloadOfflineMap, { center: location }),
    tried(contracts.saveParking, { location }),
    tried(contracts.shareLocation, { with: "bo@example.com" }),
    tried(contracts.reportIncident, { kind: "crash", location }),
  ]);
  assert.deepEqual(
    all.map(({ id, mark, refused, sent }) => [
      id.replace("google-maps::", ""),
      mark,
      refused,
      sent,
    ]),
    [
      ["saved::add", FOR_THEMSELVES, BY_BROWSER, 0],
      ["saved::remove", FOR_THEMSELVES, BY_BROWSER, 0],
      ["lists::create", FOR_THEMSELVES, BY_BROWSER, 0],
      ["labels::set", FOR_THEMSELVES, BY_BROWSER, 0],
      ["lists::share", "sends", BY_BROWSER, 0],
      ["reviews::write", "sends", BY_BROWSER, 0],
      ["photos::upload", "sends", BY_BROWSER, 0],
      ["places::suggest-edit", "sends", BY_BROWSER, 0],
      ["places::book", "sends", BY_BROWSER, 0],
      ["navigation::start", FOR_THEMSELVES, ON_THE_PHONE, 0],
      ["offline-maps::download", FOR_THEMSELVES, ON_THE_PHONE, 0],
      ["parking::save", FOR_THEMSELVES, ON_THE_PHONE, 0],
      ["location::share", "sends", ON_THE_PHONE, 0],
      ["incidents::report", "sends", ON_THE_PHONE, 0],
    ]
  );
  const writes = Object.values(contracts).flatMap((each) =>
    Predicate.isObject(each) &&
    "onBehalf" in each &&
    each.onBehalf !== undefined
      ? [String(each.id)]
      : []
  );
  assert.deepEqual(all.map(({ id }) => id).toSorted(), writes.toSorted());
});

test("the person reads who will see it, and under whose name", async () => {
  assert.equal(
    await lineOf(contracts.describeWriteReview, {
      place_id,
      rating: 4,
      text: "Quiet in the morning",
    }),
    'Review the place "ChIJk" PUBLICLY in the person\'s name: 4 of 5 stars, "Quiet in the morning". It replaces any earlier review of theirs. As default account'
  );
  assert.equal(
    await lineOf(contracts.describeBookPlace, {
      party_size: 4,
      place_id,
      time: "2026-12-29T19:00:00+01:00",
    }),
    'Book the place "ChIJk" for 4 people, "2026-12-29T19:00:00+01:00", in the person\'s name, if it wants no card, deposit or prepayment. As default account'
  );
  assert.equal(
    await lineOf(contracts.describeShareLocation, {
      minutes: 60,
      with: "bo@example.com",
    }),
    'Show "bo@example.com" where the person is, LIVE, for 60 minutes. As default account'
  );
});

test("every look-up Google charges for says so and roughly how much", () => {
  const paid = [
    contracts.autocomplete,
    contracts.computeRoute,
    contracts.currentAirQuality,
    contracts.currentWeather,
    contracts.geocode,
    contracts.getPlace,
    contracts.nearbyPlaces,
    contracts.placePhotos,
    contracts.placeReviews,
    contracts.reverseGeocode,
    contracts.routeMatrix,
    contracts.searchPlaces,
  ];
  for (const { description, id, readOnly } of paid) {
    assert.match(description, /costs the owner of the key money.*\$0\.\d/u, id);
    assert.equal(readOnly, true, id);
  }
});

const shownTo = async (to: string) =>
  await lineOf(contracts.describeShareLocation, { with: to });

test("whom the person's place is shown to and where a photo comes from say what is odd about the address", async () => {
  assert.match(
    await shownTo("bo@ex\u0430mple.com"),
    /^Show "bo@ex\u0430mple\.com" \(CYRILLIC \u0430\) where the person is/u
  );
  assert.match(await shownTo("J\u00F6rg"), /^Show "J\u00F6rg" where/u);
  assert.match(
    await lineOf(contracts.describeUploadPhoto, {
      image_url: "https://ex\u0430mple.com/a.png",
      place_id,
    }),
    /^Add the photo at "https:\/\/ex\u0430mple\.com\/a\.png" \(CYRILLIC \u0430\) to/u
  );
});

test("of a write that cannot act yet its describe function says that every call is refused, and why", async () => {
  const { run } = maps({ body: {}, status: 200 });
  const result = await run(
    call(contracts.describeWriteReview, { arguments: { place_id, rating: 4 } })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.refused, contracts.writeReview.refuses);
  assert.match(result.success.refused ?? "", /\w/u);
  // Also where a field is too many: without it the call would be refused all the same.
  const more = await run(
    call(asTheGateAsks(contracts.describeWriteReview), {
      arguments: { a_stranger: "q", place_id, rating: 4 },
    })
  );
  assert.ok(more._tag === "Success");
  assert.equal(more.success.refused, contracts.writeReview.refuses);
});
