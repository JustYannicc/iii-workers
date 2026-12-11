// The settings refuse what the worker cannot honour: a look's interval the five-minute schedule
// cannot keep.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Schema } from "effect";

import { settings } from "../src/settings.ts";

const decode = Schema.decodeUnknownExit(settings.schema);

await test("check_every_minutes is 0 or a multiple of 5, as the schedule fires every five minutes", () => {
  for (const minutes of [0, 5, 60, 1440]) {
    assert.equal(
      decode({ check_every_minutes: minutes })._tag,
      "Success",
      `${minutes}`
    );
  }
  for (const minutes of [1, 4, 7, 61]) {
    assert.equal(
      decode({ check_every_minutes: minutes })._tag,
      "Failure",
      `${minutes}`
    );
  }
});

await test("the defaults are YouTube's own grant: 10,000 units and 100 searches, half the units for looks", () => {
  const exit = decode({});
  assert.ok(exit._tag === "Success");
  assert.equal(exit.value.daily_units, 10_000);
  assert.equal(exit.value.daily_searches, 100);
  assert.equal(exit.value.look_share_percent, 50);
  assert.equal(exit.value.check_every_minutes, 60);
});
