// Where each function whose path is a template sends its request, as connect fills the template:
// the exact method, path and query, through connect's stand-in. A photo's name is a resource path
// of its own (places/<place>/photos/<photo>), so its slashes go out as real slashes.
import assert from "node:assert/strict";

import type { Answer, Sent } from "connect/testing";
import { wentTo } from "connect/testing";
import type { Effect } from "effect";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import { getPlace, placePhotos, placeReviews } from "../src/contracts.ts";
import { maps } from "./harness.ts";

// Place ids are letters, digits, _ and -, so nothing in them needs encoding.
const PLACE = "ChIJLU7jZClu5kcR4PcOOO6p3I0";
const PHOTO = `places/${PLACE}/photos/AUc7tXX_photo-1`;

// The place answers one photo name Google could give and one the worker refuses to send on, then
// each photo's media answers its address.
const google = (sent: Sent): Answer =>
  sent.path.endsWith("/media")
    ? { body: { photoUri: "https://lh3.example.com/p" }, status: 200 }
    : {
        body: {
          photos: [
            { name: PHOTO },
            { name: `places/${PLACE}/photos/a b/../c` },
          ],
        },
        status: 200,
      };

// One function's call and the requests it sends, in order.
type Case = readonly [
  name: string,
  effect: Effect.Effect<unknown, unknown, IIIWorker>,
  expected: readonly string[],
];

const cases: readonly Case[] = [
  [
    "getting a place",
    call(getPlace, { account: "work", id: PLACE }),
    [
      `GET /v1/places/${PLACE}?fields=id%2CdisplayName%2CformattedAddress%2Clocation%2Ctypes%2CprimaryTypeDisplayName%2CgoogleMapsUri%2CbusinessStatus%2Crating%2CuserRatingCount%2CregularOpeningHours.weekdayDescriptions%2CcurrentOpeningHours.openNow%2CinternationalPhoneNumber%2CwebsiteUri%2CpriceLevel%2CutcOffsetMinutes&languageCode=en&regionCode=fr`,
    ],
  ],
  [
    "getting a place with its energy, in a language of its own",
    call(getPlace, {
      account: "work",
      energy: true,
      id: PLACE,
      language: "fr-FR",
      region: "be",
    }),
    [
      `GET /v1/places/${PLACE}?fields=id%2CdisplayName%2CformattedAddress%2Clocation%2Ctypes%2CprimaryTypeDisplayName%2CgoogleMapsUri%2CbusinessStatus%2Crating%2CuserRatingCount%2CregularOpeningHours.weekdayDescriptions%2CcurrentOpeningHours.openNow%2CinternationalPhoneNumber%2CwebsiteUri%2CpriceLevel%2CutcOffsetMinutes%2CevChargeOptions%2CfuelOptions&languageCode=fr-FR&regionCode=be`,
    ],
  ],
  [
    "a place's reviews",
    call(placeReviews, { account: "work", id: PLACE }),
    [
      `GET /v1/places/${PLACE}?fields=rating%2CuserRatingCount%2Creviews&languageCode=en&regionCode=fr`,
    ],
  ],
  [
    "a place's photos, each photo's media under its own name",
    call(placePhotos, { account: "work", id: PLACE, max_pixels: 800 }),
    [
      `GET /v1/places/${PLACE}?fields=photos`,
      `GET /v1/${PHOTO}/media?maxHeightPx=800&maxWidthPx=800&skipHttpRedirect=true`,
    ],
  ],
];

for (const [name, effect, expected] of cases) {
  test(`${name} sends ${expected.join(", ")}`, async () => {
    const { run, sent } = maps(google);
    await run(effect);
    assert.deepEqual(sent.map(wentTo), expected);
  });
}
