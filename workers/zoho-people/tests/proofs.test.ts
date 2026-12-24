// What the worker takes as proof before a change: one employee under the very address asked for, a day
// the calendar has, a punch it can read, and whose an attendance entry is.
import assert from "node:assert/strict";

import type { Answer } from "connect/testing";
import type { Schema } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  cancelLeave,
  createOnDuty,
  deleteAttendance,
  deleteTimeLogs,
  describeCreateOnDuty,
  getEmployee,
  updateAttendance,
} from "../src/contracts.ts";
import { allowed, lineOf, unasked, untyped } from "./gate.ts";
import { standIn, zoho } from "./stand-in.ts";
import { ID, TYPE, world } from "./there.ts";

const RECORDS = "/people/api/forms/employee/getRecords";
const ENTRY = `/api/v3/attendance/entries/${ID}`;
const hit = (id: string, EmailID?: string) => ({
  [id]: [{ EmailID, Zoho_ID: id }],
});
const ada = hit("900000000000000001", "Ada@Example.com");

const lookUp = async (result: readonly unknown[]) => {
  const { run } = standIn(zoho({ response: { result, status: 0 } }));
  return await run(call(getEmployee, { employee: "ada@example.com" }));
};

test("an employee is the only one found, under the address asked for", async () => {
  const found = await lookUp([ada]);
  assert.ok(found._tag === "Success", JSON.stringify(found));
  const refused = await Promise.all(
    [
      [],
      [hit("900000000000000002", "not.ada@example.com")],
      [hit("900000000000000002")],
      [ada, hit("900000000000000002", "ada@example.com")],
      [{ ...ada, ...hit("900000000000000002", "grace@example.com") }],
    ].map(lookUp)
  );
  for (const each of refused) {
    assert.ok(each._tag === "Failure");
    // The address would end up in traces.
    assert.doesNotMatch(
      `${JSON.stringify(each.failure)} ${String(each.failure)}`,
      /@/u
    );
  }
});

test("a request is not taken for the person's own by a loose hit of the search", async () => {
  const ran = await allowed(
    cancelLeave,
    {
      // The person's record is kept per account, so this one is of an account of its own.
      account: "loose",
      from: "2026-03-05",
      id: ID,
      to: "2026-03-06",
      type_name: "Vacation",
    },
    (sent) =>
      sent.path === RECORDS
        ? zoho({
            response: {
              result: [hit("900000000000000001", "ada.b@example.com")],
              status: 0,
            },
          })
        : world()(sent)
  );
  assert.deepEqual([ran.failure, ran.changes], ["UnexpectedAnswer", []]);
});

test("a day the calendar does not have is refused before anyone is asked", async () => {
  const input = {
    from: "2026-02-27",
    to: "2026-02-31",
    type_id: TYPE,
    type_name: "Vacation",
  };
  const refused = await unasked(untyped(createOnDuty), input, world());
  assert.match(refused.said, /that day does not exist/u);
  assert.deepEqual(refused.paths, []);
  const leapDay = { ...input, from: "2028-02-28", to: "2028-02-29" };
  assert.match(
    await lineOf(describeCreateOnDuty, leapDay),
    /2028-02-28 to 2028-02-29/u
  );
});

interface Entry {
  readonly employee?: { readonly mail_id?: string };
  readonly entry_id?: string;
  readonly origin_day?: string;
  readonly punch_in?: Schema.Json | undefined;
}
const entry = (more: Entry) =>
  zoho({
    data: {
      employee: { mail_id: "ada@example.com" },
      entry_id: ID,
      origin_day: "05-Mar-2026",
      ...more,
    },
    status: "success",
  });

const changeCheckIn = async (punch_in: Schema.Json | undefined) =>
  await allowed(
    updateAttendance,
    { check_in: "2026-03-05T08:00", date: "2026-03-05", id: ID },
    (sent) =>
      sent.method === "GET" ? entry({ punch_in }) : zoho({ status: "success" })
  );

for (const nothing of [undefined, null, "", "-", {}, { punch: "-" }]) {
  test(`an entry whose punch_in is ${JSON.stringify(nothing) ?? "missing"} has no check-in`, async () => {
    const ran = await changeCheckIn(nothing);
    assert.equal(ran.changes.length, 1, ran.said);
  });
}

for (const unread of [
  "05-Mar-2026 08:15",
  815,
  ["05-Mar-2026 08:15"],
  { punch: 815 },
  { punch: "a quarter past eight" },
]) {
  test(`an entry whose punch_in is ${JSON.stringify(unread)} is not taken to have no check-in`, async () => {
    const ran = await changeCheckIn(unread);
    assert.deepEqual([ran.failure, ran.changes], ["not_found", []]);
  });
}

const remove = async (answer: Answer) =>
  await allowed(
    deleteAttendance,
    { account: "work", date: "2026-03-05", id: ID },
    (sent) => (sent.method === "GET" ? answer : zoho({ status: "success" }))
  );

for (const [which, more, reason] of [
  [
    "a colleague's",
    { employee: { mail_id: "grace@example.com" } },
    "somebody_elses",
  ],
  ["nobody's Zoho names", { employee: {} }, "not_found"],
  ["of another day", { origin_day: "04-Mar-2026" }, "reads_otherwise"],
  ["another one", { entry_id: "55" }, "reads_otherwise"],
  [
    "with a check-in the person did not read",
    { punch_in: { punch: "05-Mar-2026 08:15" } },
    "reads_otherwise",
  ],
] as const) {
  test(`an attendance entry that is ${which} is not deleted`, async () => {
    const ran = await remove(entry(more));
    assert.equal(ran.failure, reason);
    assert.deepEqual(ran.paths, [`GET ${ENTRY}?date=05-Mar-2026`]);
  });
}

test("more time logs than the person can read in one line are refused before anyone is asked", async () => {
  const time_logs = Array.from({ length: 5 }, (_, at) => ({
    approval_now: "notsubmitted",
    date: "2026-03-05",
    hours: 1.5,
    id: `90000000000000001${at}`,
    job_name: "Release",
  }));
  const refused = await unasked(
    untyped(deleteTimeLogs),
    { time_logs },
    world()
  );
  assert.match(refused.said, /256 characters/u);
  assert.deepEqual(refused.paths, []);
});
