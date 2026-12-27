// A name in the line a person approves: two that differ only in what nobody sees read differently.
import assert from "node:assert/strict";

import { lineSaid, saidRaw, sameToThePerson } from "person-approval/testing";
import { test } from "vitest";

import { describeDeleteTimesheetLive } from "../src/describing.ts";

const lineOf = (name: string) =>
  lineSaid(describeDeleteTimesheetLive, {
    employee: "ada@example.com",
    from: "2026-03-05",
    hours_now: 3,
    id: "900000000000000009",
    name,
    status_now: "pending",
    to: "2026-03-06",
  });

test("two names of a timesheet that differ in one character read differently", async () => {
  assert.deepEqual(await sameToThePerson(lineOf), []);
});

test("every line writes out what a call puts into it", async () => {
  const { problems, untried } = await saidRaw({
    calls: {
      "zoho-people::attendance::regularize": [
        {
          account: "work",
          check_in: "08:15",
          check_out: "17:30",
          date: "2026-03-04",
          description: "Left at half past five",
          reason: "Forgot",
        },
      ],
      "zoho-people::permissions::create": [
        {
          account: "work",
          date: "2026-03-05",
          from: "09:00",
          reason: "Dentist",
          to: "11:00",
          type_id: "900000000000000004",
          type_name: "Vacation",
        },
      ],
    },
    src: new URL("../src/", import.meta.url),
  });
  assert.deepEqual({ problems, untried }, { problems: [], untried: [] });
});
