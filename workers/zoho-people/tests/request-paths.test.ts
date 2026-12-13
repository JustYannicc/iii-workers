// Where each function whose path is a template sends its request, as connect fills the template:
// the exact method, path and query, through connect's stand-in.
import assert from "node:assert/strict";

import { wentTo } from "connect/testing";
import type { Effect } from "effect";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import {
  cancelCompOff,
  cancelGrant,
  cancelLeave,
  checkIn,
  checkOut,
  deleteAttendance,
  updateAttendance,
} from "../src/contracts.ts";
import { standIn, zoho } from "./stand-in.ts";

// Zoho People's ids are digits (Id), so nothing in them needs encoding.
const ID = "412762000001234567";

type Call = Effect.Effect<unknown, unknown, IIIWorker>;

const cases: readonly (readonly [string, Call, readonly string[]])[] = [
  [
    "checking in",
    call(checkIn, { account: "work", note: "Q3 plan/draft" }),
    ["POST /api/v3/attendance/entries/in"],
  ],
  [
    "checking out",
    call(checkOut, { account: "work" }),
    ["POST /api/v3/attendance/entries/out"],
  ],
  [
    "changing an attendance entry",
    call(updateAttendance, {
      account: "work",
      check_in: "2026-03-05T08:15:00",
      check_in_note: "a.b+c@example.com",
      date: "2026-03-05",
      id: ID,
    }),
    ["PUT /api/v3/attendance/entries/412762000001234567"],
  ],
  [
    "deleting an attendance entry",
    call(deleteAttendance, { account: "work", date: "2026-03-05", id: ID }),
    ["DELETE /api/v3/attendance/entries/412762000001234567?date=05-Mar-2026"],
  ],
  [
    "cancelling a leave",
    call(cancelLeave, { account: "work", id: ID, reason: "Q3 plan/draft" }),
    ["PATCH /api/v3/leave-tracker/leaves/412762000001234567"],
  ],
  [
    "cancelling a comp-off request",
    call(cancelCompOff, { account: "work", id: ID }),
    ["PATCH /api/v3/leave-tracker/compensatory/412762000001234567"],
  ],
  [
    "cancelling a leave grant",
    call(cancelGrant, { account: "work", id: ID }),
    ["PATCH /api/v3/leave-tracker/grant/412762000001234567"],
  ],
];

for (const [name, effect, expected] of cases) {
  test(`${name} sends ${expected.join(", ")}`, async () => {
    const { run, sent } = standIn(zoho({ status: "success" }));
    await run(effect);
    assert.deepEqual(sent.map(wentTo), expected);
  });
}
