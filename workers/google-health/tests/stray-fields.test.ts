// What a write takes, and nothing else: a field it does not know is refused by its name, so that no call
// does less than its caller thinks. No engine and no Google Health.
import assert from "node:assert/strict";

import { droppedByWrites } from "person-approval/testing";
import { test } from "vitest";

import * as contracts from "../src/contracts.ts";

test("a write refuses a field it does not take, and says which", () => {
  assert.deepEqual(
    droppedByWrites({
      calls: {
        "google-health::account::delete": {},
        "google-health::changes::watch": {},
        "google-health::community::post": {},
        "google-health::data-points::delete": {},
        "google-health::data-points::edit": {},
        "google-health::devices::set": {},
        "google-health::exercises::log": {
          activity: "RUNNING",
          end: "2026-12-25T09:00:00Z",
          start: "2026-12-25T09:00:00Z",
        },
        "google-health::exercises::route": {
          id: "i1",
        },
        "google-health::export::start": {},
        "google-health::food::log": {
          at: "2026-12-25T09:00:00Z",
          name: "French",
        },
        "google-health::friends::send": {},
        "google-health::goals::set": {},
        "google-health::measurements::log": {
          at: "2026-12-25T09:00:00Z",
          type: "weight",
          value: 1,
        },
        "google-health::mindfulness::log": {
          end: "2026-12-25T09:00:00Z",
          start: "2026-12-25T09:00:00Z",
        },
        "google-health::moods::log": {
          at: "2026-12-25T09:00:00Z",
          moods: ["HAPPY"],
        },
        "google-health::ovulation-tests::log": {
          at: "2026-12-25T09:00:00Z",
          result: "NEGATIVE",
        },
        "google-health::periods::log": {
          end: "2026-12-25T09:00:00Z",
          start: "2026-12-25T09:00:00Z",
        },
        "google-health::settings::set": {},
        "google-health::sharing::set": {},
        "google-health::sleep::log": {
          end: "2026-12-25T09:00:00Z",
          start: "2026-12-25T09:00:00Z",
        },
        "google-health::symptoms::log": {
          at: "2026-12-25T09:00:00Z",
          symptoms: ["COUGH"],
        },
        "google-health::time-zone::set": {},
        "google-health::water::log": {
          at: "2026-12-25T09:00:00Z",
          millilitres: 1,
        },
      },
      exported: Object.values(contracts),
    }),
    []
  );
});
