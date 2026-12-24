// What Zoho does with a call beyond what the caller wrote is in the line the person approves: what it
// decides where a field is left out, and, in fewer words, also in a call that fills the line.
import assert from "node:assert/strict";

import { test } from "vitest";

import * as contracts from "../src/contracts.ts";
import { lineOf } from "./gate.ts";
import { ID, JOB, TYPE } from "./there.ts";

const type = { type_id: TYPE, type_name: "Vacation" };
const range = { from: "2026-03-05", to: "2026-03-06" };

test("what Zoho or the organisation decides, where the call leaves a field out, is said", async () => {
  assert.match(
    await lineOf(contracts.describeAddAttendance, {
      check_in: "2026-03-05T08:15",
      employee: "grace@example.com",
    }),
    /no check-out, in their time zone in Zoho\./u
  );
  assert.match(
    await lineOf(contracts.describeCreateFor, {
      date: "2026-03-05",
      employee: "grace@example.com",
      hours: 2,
      job_id: JOB,
      job_name: "Release",
    }),
    /, billable or not as the organisation set\./u
  );
  assert.match(
    await lineOf(contracts.describeCreateCompOff, { worked: "2026-03-01" }),
    /, to expire as your organisation set\./u
  );
});

test("a part of a day is said to be any, unless the call says which", async () => {
  const onDuty = { ...range, ...type };
  assert.match(
    await lineOf(contracts.describeCreateOnDuty, { ...onDuty, part: "half" }),
    /, half days, which half not said\./u
  );
  assert.match(
    await lineOf(contracts.describeCreateOnDuty, {
      ...onDuty,
      part: "quarter",
    }),
    /, quarter days, which quarter not said\./u
  );
  assert.match(
    await lineOf(contracts.describeCreateOnDuty, onDuty),
    /, whole days\. The/u
  );
  assert.match(
    await lineOf(contracts.describeCreateLeave, {
      ...onDuty,
      days: [{ count: 0.5, date: "2026-03-05" }],
    }),
    /2026-03-05 counted 0\.5 \(which part not said\)\./u
  );
  assert.doesNotMatch(
    await lineOf(contracts.describeCreateLeave, {
      ...onDuty,
      days: [{ count: 0.5, date: "2026-03-05", half: "first" }],
    }),
    /not said/u
  );
});

test("a rejected timesheet has to be sent again, and an approved one may go on to others", async () => {
  const sheet = {
    ...range,
    employee: "grace@example.com",
    id: ID,
    name: "Week 10",
  };
  assert.match(
    await lineOf(contracts.describeDecideTimesheet, {
      ...sheet,
      decision: "approved",
    }),
    /Later approvers, if any, still decide; pay may depend on it\./u
  );
  assert.match(
    await lineOf(contracts.describeDecideTimesheet, {
      ...sheet,
      decision: "rejected",
    }),
    /^REJECT .* They have to send it again\./u
  );
});

test("a call that fills the line says what follows in fewer words, and is not refused for it", async () => {
  const leave = { ...range, ...type };
  assert.match(
    await lineOf(contracts.describeCreateLeave, leave),
    /The approver gets it, or it counts at once where none is set\. What exceeds the balance may go unpaid; colleagues can see it\./u
  );
  assert.match(
    await lineOf(contracts.describeCreateLeave, {
      ...leave,
      type_name: "V".repeat(60),
    }),
    /It goes to the approver, if any\. What exceeds the balance may go unpaid\./u
  );
});
