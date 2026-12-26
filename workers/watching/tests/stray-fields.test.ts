// What a write takes, and nothing else: a field it does not know is refused by its name, so that no call
// does less than its caller thinks. No engine.
import assert from "node:assert/strict";

import { droppedByWrites } from "person-approval/testing";
import { test } from "vitest";

import * as contracts from "../src/contracts.ts";

const ITEM =
  "It takes a whole item as its service gave it, and a newer service may say more of one.";
const PLAYS =
  "Services call it as plays happen, each released apart from this worker, and a play has to be kept.";
const SHARED =
  "The layer and a service behind it are released apart: an older service leaves out what it does not know.";

const item = {
  id: "m1",
  kind: "movie",
  plays_in: "Demo",
  service: "demo",
  title: "A film",
  url: "https://example.com/m1",
};
const entry = { item_id: "m1", list: "later" };
const at = "2026-12-25T20:00:00Z";

test("every write refuses a field it does not take, by its name, or says why it takes more", () => {
  assert.deepEqual(
    droppedByWrites({
      calls: {
        "watching::archives::import": { archive: "old" },
        "watching::archives::remove": { archive: "old" },
        "watching::history::correct": { id: "p1" },
        "watching::history::forget": {
          id: "p1",
          started_at_now: at,
          title_now: "A film",
        },
        "watching::history::import": { service: "demo" },
        "watching::history::record": { at, item },
        "watching::later::remove": { item },
        "watching::later::save": { item },
        "watching::list-items::add": { ...entry, service: "demo" },
        "watching::list-items::remove": { ...entry, service: "demo" },
        "watching::progress::set": {
          item_id: "m1",
          position_seconds: 60,
          service: "demo",
        },
        "watching::requests::record": { item, where: "A friend" },
        "watching::requests::withdraw": { id: "r1" },
        "watching::watched::set": {
          item_id: "m1",
          service: "demo",
          watched: true,
        },
        "watching::watching::list-items::add": entry,
        "watching::watching::list-items::remove": entry,
      },
      exported: Object.values(contracts),
      takesMore: {
        "watching::archives::import": ITEM,
        "watching::history::correct": ITEM,
        "watching::history::record": PLAYS,
        "watching::later::remove": ITEM,
        "watching::later::save": ITEM,
        "watching::requests::record": ITEM,
        "watching::watching::list-items::add": SHARED,
        "watching::watching::list-items::remove": SHARED,
      },
    }),
    []
  );
});

test("a service behind the layer takes a call of a newer layer", () => {
  const demo = {
    "demo::watching::list-items::add": entry,
    "demo::watching::list-items::remove": entry,
    "demo::watching::progress::set": { item_id: "m1", position_seconds: 60 },
    "demo::watching::watched::set": { item_id: "m1", watched: true },
  };
  assert.deepEqual(
    droppedByWrites({
      calls: demo,
      exported: Object.values(contracts.providerContracts("demo")),
      takesMore: Object.fromEntries(
        Object.keys(demo).map((id) => [id, SHARED])
      ),
    }),
    []
  );
});
