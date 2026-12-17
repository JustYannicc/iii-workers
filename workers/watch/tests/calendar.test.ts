import assert from "node:assert/strict";

import { test } from "vitest";

import { nextBoundary } from "../src/calendar.ts";

test("daily and monthly renewals follow civil dates across both changes of clock", () => {
  const zone = "America/Los_Angeles";
  assert.equal(
    nextBoundary(Date.UTC(2026, 2, 8, 8), "calendar_day", zone),
    Date.UTC(2026, 2, 9, 7)
  );
  assert.equal(
    nextBoundary(Date.UTC(2026, 10, 1, 7), "calendar_day", zone),
    Date.UTC(2026, 10, 2, 8)
  );
  assert.equal(
    nextBoundary(Date.UTC(2028, 1, 1), "calendar_month", "UTC"),
    Date.UTC(2028, 2, 1)
  );
  assert.equal(
    nextBoundary(Date.UTC(2028, 1, 2), "calendar_month", "UTC"),
    null
  );
  assert.equal(
    nextBoundary(Date.UTC(2028, 1, 1), "calendar_month", "unknown"),
    null
  );
});
