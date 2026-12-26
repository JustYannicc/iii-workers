// What a write takes, and nothing else: a field it does not know is refused by its name, so that no call
// does less than its caller thinks. No engine and no YouTube.
import assert from "node:assert/strict";

import { droppedByWrites } from "person-approval/testing";
import { test } from "vitest";

import * as contracts from "../src/contracts.ts";

test("a write refuses a field it does not take, and says which", () => {
  assert.deepEqual(
    droppedByWrites({
      calls: {
        "youtube::channels::dont-recommend": {
          channel_id: "a1",
        },
        "youtube::comments::create": {
          text: "Hello",
          video_id: "x1",
        },
        "youtube::history::clear": {},
        "youtube::history::pause": {
          paused: true,
        },
        "youtube::history::remove": {
          id: "a1",
        },
        "youtube::live::super-chat": {
          amount: 5,
          currency: "USD",
          text: "Hello",
          video_id: "v1",
        },
        "youtube::memberships::join": {
          amount: 5,
          channel_id: "UC1",
          currency: "USD",
          tier: "Member",
        },
        "youtube::on-account-removed": {},
        "youtube::playlist-items::move": {
          item_id: "a1",
          list: "x1",
          position: 0,
        },
        "youtube::playlists::create": {
          title: "Evening",
        },
        "youtube::playlists::delete": {
          id: "a1",
          name_now: "Trip",
          privacy_now: "private",
        },
        "youtube::playlists::save": {
          id: "a1",
        },
        "youtube::playlists::update": {
          id: "a1",
        },
        "youtube::subscriptions::bell": {
          channel_id: "a1",
          bell: "all",
        },
        "youtube::subscriptions::create": {
          channel_id: "a1",
          name: "Trip",
        },
        "youtube::subscriptions::delete": {
          channel_id: "a1",
        },
        "youtube::videos::delete": {
          id: "a1",
        },
        "youtube::videos::not-interested": {
          id: "a1",
        },
        "youtube::videos::rate": {
          id: "a1",
          rating: "like",
          title: "Evening",
        },
        "youtube::videos::report": {
          id: "a1",
          reason_id: "x1",
        },
        "youtube::videos::update": {
          id: "a1",
        },
        "youtube::videos::upload": {
          file: {
            bucket: "x1",
            key: "x1",
          },
          title: "Evening",
        },
        "youtube::watching::list-items::add": {
          item_id: "e1",
          list: "x1",
        },
        "youtube::watching::list-items::remove": {
          item_id: "e1",
          list: "x1",
        },
        "youtube::watching::progress::set": {
          item_id: "e1",
          position_seconds: 0,
        },
        "youtube::watching::watched::set": {
          item_id: "e1",
          watched: true,
        },
      },
      exported: Object.values(contracts),
      takesMore: {
        "youtube::on-account-removed":
          "The engine puts fields of its own into what it hands an observer.",
        "youtube::watching::list-items::add":
          "The contract of watching, which every service it reads from serves.",
        "youtube::watching::list-items::remove":
          "The contract of watching, which every service it reads from serves.",
        "youtube::watching::progress::set":
          "The contract of watching, which every service it reads from serves.",
        "youtube::watching::watched::set":
          "The contract of watching, which every service it reads from serves.",
      },
    }),
    []
  );
});
