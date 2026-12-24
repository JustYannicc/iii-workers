// Where each function whose path is a template sends its request, as connect fills the template:
// the exact method, path and query, through connect's stand-in.
import assert from "node:assert/strict";

import { wentTo } from "connect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import { deleteAttendance } from "../src/contracts.ts";
import { changes } from "./changes.ts";
import { standIn, zoho } from "./stand-in.ts";

// Zoho People's ids are digits (Id), so nothing in them needs encoding.
const ID = "412762000001234567";

test("deleting an attendance entry reads it and sends its id in the path", async () => {
  const { run, sent } = standIn((request) =>
    request.method === "GET"
      ? zoho({
          data: {
            employee: { mail_id: "ada@example.com" },
            entry_id: ID,
            origin_day: "05-Mar-2026",
          },
          status: "success",
        })
      : zoho({ status: "success" })
  );
  await run(
    call(deleteAttendance, { account: "work", date: "2026-03-05", id: ID })
  );
  assert.deepEqual(sent.map(wentTo), [
    "GET /api/v3/attendance/entries/412762000001234567?date=05-Mar-2026",
    "DELETE /api/v3/attendance/entries/412762000001234567?date=05-Mar-2026",
  ]);
});

// asks.test.ts holds every path these send; here only that each one with an id in it is there.
test("every path with an id in it is asserted for the functions that ask", () => {
  const inPath = changes
    .flatMap(({ expected }) => expected.paths)
    .map((path) => path.split("?")[0] ?? "")
    .filter((path) => /\/\d{18}$/u.test(path));
  assert.deepEqual([...new Set(inPath)].toSorted(), [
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
