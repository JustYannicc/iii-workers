// What Zoho does with a call beyond what the caller wrote is in the line the person approves: what it
// decides where a field is left out, and, in fewer words, also in a call that fills the line.
import assert from "node:assert/strict";

import { test } from "vitest";

import * as contracts from "../src/contracts.ts";
import { lineOf, linesOf } from "./gate.ts";
import { ID, JOB, LOG, TYPE } from "./there.ts";

const type = { type_id: TYPE, type_name: "Vacation" };
const range = { from: "2026-03-05", to: "2026-03-06" };

test("what Zoho or the organisation decides, where the call leaves a field out, is said", async () => {
  assert.match(
    await lineOf(contracts.describeAddAttendance, {
      check_in: "2026-03-05T08:15",
    }),
    /no check-out, in your time zone in Zoho\./u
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
    /^REJECT .* They have to send it again; pay may depend on it\./u
  );
});

test("time rejected on its own has to be sent again, whatever becomes of the rest", async () => {
  const one = { date: "2026-03-05", id: LOG, job_name: "Release" };
  const sheet = {
    ...range,
    employee: "g@example.com",
    id: ID,
    name: "Week 10",
  };
  const lines = await linesOf(contracts.describeDecideTimesheet, [
    {
      ...sheet,
      decision: "approved",
      time_logs: [{ ...one, decision: "rejected" }],
    },
    {
      ...sheet,
      decision: "rejected",
      time_logs: [{ ...one, decision: "approved" }],
    },
    {
      ...sheet,
      decision: "rejected",
      time_logs: [{ ...one, decision: "rejected" }],
    },
  ]);
  assert.match(
    lines[0] ?? "",
    /, but rejected, to be sent again: 2026-03-05 "Release"/u
  );
  assert.match(lines[1] ?? "", /They have to send the rejected time again/u);
  assert.match(lines[2] ?? "", /They have to send it again/u);
});

test("another employee's attendance is not added without the time zone it is in", async () => {
  const entry = { check_in: "2026-03-05T08:15", employee: "grace@example.com" };
  const [without, with_] = await linesOf(contracts.describeAddAttendance, [
    entry,
    { ...entry, time_zone: "Europe/Paris" },
  ]);
  assert.match(
    without ?? "",
    /^This will be refused: another employee's entry needs time_zone/u
  );
  assert.match(with_ ?? "", /, time zone "Europe\/Paris"\. Payroll/u);
});

test("a timesheet is sent for approval, not to an approver there may not be", async () => {
  assert.match(
    await lineOf(contracts.describeCreateTimesheet, {
      ...range,
      name: "Week 10",
      submit: true,
    }),
    /, and SEND it for approval\./u
  );
});

/** Whom each call reaches beside the approver, for an employee of any length of name. */
const REACHES = [
  {
    linesFor: async (people: readonly string[]) =>
      await linesOf(
        contracts.describeCreateLeave,
        people.map((employee) => ({
          ...range,
          ...type,
          employee,
          reason: "Family",
        }))
      ),
    says: /colleagues can see the leave\./u,
  },
  {
    linesFor: async (people: readonly string[]) =>
      await linesOf(
        contracts.describeAddAttendance,
        people.map((employee) => ({
          check_in: "2026-03-05T08:15",
          employee,
          time_zone: "Europe/Paris",
        }))
      ),
    says: /Payroll may read it; managers may be told\./u,
  },
  {
    linesFor: async (people: readonly string[]) =>
      await linesOf(
        contracts.describeUpdateAttendance,
        people.map((employee) => ({
          check_in: "2026-03-05T08:00",
          check_in_now: "2026-03-05T08:15",
          check_out: "2026-03-05T17:00",
          check_out_now: "2026-03-05T17:15",
          date: "2026-03-05",
          employee,
          id: ID,
        }))
      ),
    says: /Old notes? may (?:be lost|go)\. Payroll (?:may read it; managers may be told|and managers may see it)\./iu,
  },
  {
    linesFor: async (people: readonly string[]) =>
      await linesOf(
        contracts.describeDeleteAttendance,
        people.map((employee) => ({
          check_in_now: "2026-03-05T08:15",
          date: "2026-03-05",
          employee,
          id: ID,
        }))
      ),
    says: /Payroll may read it; managers may be told\./u,
  },
] as const;

test("a line says whom the call reaches however little room there is, or the call is refused", async () => {
  const people = Array.from(
    { length: 120 },
    (_, at) => `${"g".repeat(at)}race.hopper@example.com`
  );
  const all = await Promise.all(
    REACHES.map(async ({ linesFor, says }) => ({
      lines: await linesFor(people),
      says,
    }))
  );
  for (const { lines, says } of all) {
    const refused = lines.filter((line) => line.startsWith("This will be"));
    assert.ok(refused.length > 0 && !refused.includes(lines[0] ?? ""));
    for (const line of lines.filter((one) => !refused.includes(one))) {
      assert.match(line, says);
    }
  }
});

test("a short line of a changed entry says its day once, and another day whole", async () => {
  const entry = {
    check_in_now: "2026-03-05T08:15",
    check_out_now: "2026-03-05T17:15",
    date: "2026-03-05",
    employee: "grace.hopper@example.com",
    id: ID,
  };
  const [noted, late] = await linesOf(contracts.describeUpdateAttendance, [
    {
      ...entry,
      check_in: "2026-03-05T08:00",
      check_in_note: "Forgot to check in",
      check_out: "2026-03-05T17:00",
    },
    {
      ...entry,
      check_in: "2026-03-05T08:00",
      check_out: "2026-03-06T00:30",
      employee: "grace.brewster.hopper@example.com",
    },
  ]);
  assert.match(
    noted ?? "",
    /, now 08:15 to 17:15: in 08:00, out 17:00, in note "Forgot to check in"\. Old in note goes, out note may\. Payroll/u
  );
  assert.match(
    late ?? "",
    /now 08:15 to 17:15: in 08:00, out 2026-03-06T00:30\. Old notes may go\. Payroll/u
  );
});

test("a call that fills the line says what follows in fewer words, and is not refused for it", async () => {
  const leave = { ...range, ...type };
  assert.match(
    await lineOf(contracts.describeCreateLeave, leave),
    /The approver gets it, or it may count at once where none is set\. All or part may go unpaid; colleagues can see the leave\./u
  );
  assert.match(
    await lineOf(contracts.describeCreateLeave, {
      ...leave,
      type_name: "V".repeat(60),
    }),
    /It goes to the approver, if any, may go unpaid, and colleagues can see the leave\./u
  );
});
