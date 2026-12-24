// Where each function whose path is a template sends its request, as connect fills the template:
// asks.test.ts holds every path the functions that ask send, method and query included; here that each
// one with an id in it is among them.
import assert from "node:assert/strict";

import { test } from "vitest";

import { changes } from "./changes.ts";

test("every path with an id in it is asserted for the functions that ask", () => {
  const inPath = changes
    .flatMap(({ expected }) => expected.paths)
    .map((path) => path.split("?")[0] ?? "")
    .filter((path) => /\/\d{18}$/u.test(path));
  assert.deepEqual([...new Set(inPath)].toSorted(), [
    "DELETE /api/v3/attendance/entries/900000000000000017",
    "GET /api/v3/attendance/entries/900000000000000017",
    "GET /api/v3/leave-tracker/compensatory/900000000000000017",
    "GET /api/v3/leave-tracker/grant/900000000000000017",
    "GET /api/v3/leave-tracker/leaves/900000000000000017",
    "GET /api/v3/time-tracker/jobs/900000000000000002",
    "PATCH /api/v3/leave-tracker/compensatory/900000000000000017",
    "PATCH /api/v3/leave-tracker/grant/900000000000000017",
    "PATCH /api/v3/leave-tracker/leaves/900000000000000017",
    "PUT /api/v3/attendance/entries/900000000000000017",
  ]);
});
