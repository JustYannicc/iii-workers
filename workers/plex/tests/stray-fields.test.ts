// What a write takes, and nothing else: a field it does not know is refused by its name, so that no call
// does less than its caller thinks. No engine and no Plex.
import assert from "node:assert/strict";

import { droppedByWrites } from "person-approval/testing";
import { test } from "vitest";

import * as contracts from "../src/contracts.ts";

test("a write refuses a field it does not take, and says which", () => {
  assert.deepEqual(
    droppedByWrites({
      calls: {
        "plex::collection-items::add": {
          collection: "12",
          item_id: "12",
        },
        "plex::collection-items::remove": {
          collection: "12",
          item_id: "12",
        },
        "plex::items::download": {
          id: "12",
        },
        "plex::items::rate": {
          id: "12",
          rating: 0,
          title: "Evening",
          year: 1999,
        },
        "plex::libraries::share": {
          libraries: ["x1"],
          with: "bo",
        },
        "plex::on-account-changed": {
          input: {
            account: "work",
            service: "x1",
            status: "x1",
          },
        },
        "plex::playback::cast": {
          item_id: "12",
          player: "p1",
        },
        "plex::playback::control": {
          action: "play",
          player: "p1",
        },
        "plex::playback::seek": {
          player: "p1",
          position_seconds: 0,
        },
        "plex::playlists::create": {
          item_ids: ["12"],
          title: "Evening",
        },
        "plex::playlists::delete": {
          id: "12",
          name_now: "Trip",
        },
        "plex::playlists::rename": {
          id: "12",
          title: "Evening",
        },
        "plex::plays::check": {},
        "plex::recordings::schedule": {
          airing: "a1",
          whole_show: true,
        },
        "plex::watching::list-items::add": {
          item_id: "e1",
          list: "x1",
        },
        "plex::watching::list-items::remove": {
          item_id: "e1",
          list: "x1",
        },
        "plex::watching::progress::set": {
          item_id: "e1",
          position_seconds: 0,
        },
        "plex::watching::watched::set": {
          item_id: "e1",
          watched: true,
        },
        "plex::webhook": {
          body: {},
          headers: {},
          method: "x1",
          path: "x1",
          path_params: {},
          query_params: {},
        },
      },
      exported: Object.values(contracts),
      takesMore: {
        "plex::on-account-changed":
          "The engine puts fields of its own into what it hands an observer.",
        "plex::watching::list-items::add":
          "The contract of watching, which every service it reads from serves.",
        "plex::watching::list-items::remove":
          "The contract of watching, which every service it reads from serves.",
        "plex::watching::progress::set":
          "The contract of watching, which every service it reads from serves.",
        "plex::watching::watched::set":
          "The contract of watching, which every service it reads from serves.",
        "plex::webhook":
          "iii's http worker hands it a whole request, which may hold more one day.",
      },
    }),
    []
  );
});
