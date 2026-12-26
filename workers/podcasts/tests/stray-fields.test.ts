// What a write takes, and nothing else: a field it does not know is refused by its name, so that no call
// does less than its caller thinks. No engine and no feed.
import assert from "node:assert/strict";

import { droppedByWrites } from "person-approval/testing";
import { test } from "vitest";

import * as contracts from "../src/contracts.ts";

test("a write refuses a field it does not take, and says which", () => {
  assert.deepEqual(
    droppedByWrites({
      calls: {
        "podcasts::episodes::copy": {
          id: "e1",
          private_now: false,
          show_now: "The show",
          title_now: "The episode",
          wait_seconds: 0,
        },
        "podcasts::feeds::add": {
          address: "https://example.com/feed.xml",
        },
        "podcasts::feeds::delete": {
          id: "f1",
          private_now: false,
          title_now: "The show",
        },
        "podcasts::feeds::follow": {
          address: "https://example.com/feed.xml",
        },
        "podcasts::feeds::import": {
          opml: "<opml/>",
        },
        "podcasts::feeds::move": {
          address: "https://example.com/feed.xml",
          id: "e1",
        },
        "podcasts::feeds::open": {
          id: "e1",
        },
        "podcasts::feeds::refresh": {
          id: "e1",
        },
        "podcasts::feeds::remove": {
          id: "e1",
          title: "Evening",
        },
        "podcasts::feeds::resume": {
          id: "e1",
        },
        "podcasts::feeds::unfollow": {
          id: "e1",
        },
        "podcasts::watching::list-items::add": {
          item_id: "e1",
          list: "x1",
        },
        "podcasts::watching::list-items::remove": {
          item_id: "e1",
          list: "x1",
        },
        "podcasts::watching::progress::set": {
          item_id: "e1",
          position_seconds: 0,
        },
        "podcasts::watching::watched::set": {
          item_id: "e1",
          watched: true,
        },
      },
      exported: Object.values(contracts),
      takesMore: {
        "podcasts::watching::list-items::add":
          "The contract of watching, which every service it reads from serves.",
        "podcasts::watching::list-items::remove":
          "The contract of watching, which every service it reads from serves.",
        "podcasts::watching::progress::set":
          "The contract of watching, which every service it reads from serves.",
        "podcasts::watching::watched::set":
          "The contract of watching, which every service it reads from serves.",
      },
    }),
    []
  );
});
