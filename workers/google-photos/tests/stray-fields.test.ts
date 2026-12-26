// What a write takes, and nothing else: a field it does not know is refused by its name, so that no call
// does less than its caller thinks. No engine and no Google Photos.
import assert from "node:assert/strict";

import { droppedByWrites } from "person-approval/testing";
import { test } from "vitest";

import * as contracts from "../src/contracts.ts";

test("a write refuses a field it does not take, and says which", () => {
  assert.deepEqual(
    droppedByWrites({
      calls: {
        "google-photos::albums::add-enrichment": {
          album_title: "Trip",
          id: "i1",
          enrichment: {
            kind: "text",
            text: "Hello",
          },
        },
        "google-photos::albums::add-items": {
          album_title: "Trip",
          id: "i1",
          items: [
            {
              filename: "a.jpg",
              id: "i1",
            },
          ],
        },
        "google-photos::albums::create": {
          title: "Trip",
        },
        "google-photos::albums::delete": {
          id: "i1",
        },
        "google-photos::albums::remove-items": {
          album_title: "Trip",
          id: "i1",
          items: [
            {
              filename: "a.jpg",
              id: "i1",
            },
          ],
        },
        "google-photos::albums::update": {
          album_title: "Trip",
          id: "i1",
          cover: {
            filename: "a.jpg",
            id: "i1",
          },
        },
        "google-photos::creations::create": {
          item_ids: ["i1", "i2"],
          kind: "collage",
        },
        "google-photos::exports::read": {
          archive_id: "z1",
        },
        "google-photos::library-items::update": {
          description: "Hello",
          description_now: "Hi",
          filename: "a.jpg",
          id: "i1",
        },
        "google-photos::library::edit": {
          item_id: "i1",
        },
        "google-photos::library::trash": {
          item_ids: ["i1"],
        },
        "google-photos::library::update": {
          archived: true,
          item_ids: ["i1"],
        },
        "google-photos::media::download": {
          id: "i1",
          session_id: "s1",
          source: "picked",
          type: "PHOTO",
        },
        "google-photos::my-albums::update": {
          add_item_ids: ["i1"],
          id: "i1",
        },
        "google-photos::photos::add": {
          file: {
            base64: "aGk=",
            content_type: "image/jpeg",
          },
          filename: "a.jpg",
        },
        "google-photos::photos::albums::add": {
          album_id: "a1",
          album_title: "Trip",
          photos: [
            {
              filename: "a.jpg",
              id: "i1",
            },
          ],
        },
        "google-photos::photos::albums::create": {
          title: "Trip",
        },
        "google-photos::photos::albums::remove": {
          album_id: "a1",
          album_title: "Trip",
          photos: [
            {
              filename: "a.jpg",
              id: "i1",
            },
          ],
        },
        "google-photos::prints::order": {
          item_ids: ["i1"],
          max_total: {
            amount: 500,
            currency: "EUR",
          },
          product: "prints",
        },
        "google-photos::sessions::create": {},
        "google-photos::sessions::delete": {
          id: "i1",
        },
        "google-photos::settings::update": {
          face_groups: true,
        },
        "google-photos::shared-albums::join": {
          link: "https://example.com/a",
        },
        "google-photos::shared-albums::leave": {
          id: "i1",
        },
        "google-photos::sharing::share": {
          album_id: "a1",
          link: true,
        },
      },
      exported: Object.values(contracts),
    }),
    []
  );
});
