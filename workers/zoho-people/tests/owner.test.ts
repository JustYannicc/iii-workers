// Whose a time log is, read before one is changed: another person's, and one whose owner Zoho does
// not say, send no change.
import assert from "node:assert/strict";

import type { Answer, Sent } from "connect/testing";
import { Effect } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  NotTheirTime,
  ServiceRefused,
  deleteTimeLogs,
  pauseTimer,
  resumeTimer,
  updateTimeLog,
  updateTimeLogFor,
} from "../src/contracts.ts";
import { gated, once } from "./gate.ts";
import { BY_HAND, DETAILS, standIn, timeLogDetails, zoho } from "./stand-in.ts";

const MINE = "900000000000000007";
const THEIRS = "900000000000000009";
const DONE = zoho({
  response: { result: [{ timeLogId: MINE }], status: 0 },
});

/** Every function that changes a time log as the person's own, on one id. */
const changesTo = (id: string) => [
  Effect.asVoid(call(pauseTimer, { time_log_id: id })),
  Effect.asVoid(call(resumeTimer, { time_log_id: id })),
  Effect.asVoid(call(updateTimeLog, { hours: 2, id })),
];

const details = (answer: (sent: Sent) => Answer) =>
  standIn((sent) => (sent.path === DETAILS ? answer(sent) : DONE));

const allRefused = async (
  { run, sent }: ReturnType<typeof standIn>,
  why: NotTheirTime["why"]
) => {
  const results = await Promise.all(
    changesTo(THEIRS).map(async (each) => await run(each))
  );
  for (const result of results) {
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NotTheirTime
    );
    assert.equal(result.failure.why, why);
    assert.equal(result.failure.time_log_id, THEIRS);
  }
  assert.deepEqual(
    sent.map((each) => `${each.method} ${each.path}`),
    results.map(() => `GET ${DETAILS}`)
  );
};

test("a colleague's time log is not paused, resumed or changed, and the failure does not name them", async () => {
  const zohoPeople = details((sent) =>
    timeLogDetails(sent, "grace@example.com")
  );
  await allRefused(zohoPeople, "somebody_else");
  const refused = await zohoPeople.run(
    call(pauseTimer, { time_log_id: THEIRS })
  );
  assert.ok(refused._tag === "Failure");
  assert.doesNotMatch(JSON.stringify(refused.failure), /grace/u);
});

test("a time log whose owner Zoho does not say is left alone", async () => {
  await allRefused(
    details((sent) => timeLogDetails(sent, undefined)),
    "owner_not_said"
  );
  await allRefused(
    details(() => zoho({ response: { result: [], status: 0 } })),
    "owner_not_said"
  );
  await allRefused(
    details(() => zoho({ response: { message: "Nothing", status: 0 } })),
    "owner_not_said"
  );
  // An answer about another time log says nothing about this one.
  await allRefused(
    details((sent) =>
      timeLogDetails(sent, "ada@example.com", { timelogId: MINE })
    ),
    "owner_not_said"
  );
});

test("a refusal of the look at the time log stops the change", async () => {
  const { run, sent } = details(() =>
    zoho({
      response: {
        errors: [{ code: 9000, message: "Permission denied" }],
        status: 1,
      },
    })
  );
  const results = await Promise.all(
    changesTo(THEIRS).map(async (each) => await run(each))
  );
  for (const result of results) {
    assert.ok(
      result._tag === "Failure" && result.failure instanceof ServiceRefused
    );
    assert.equal(result.failure.code, "9000");
  }
  assert.ok(sent.every((each) => each.path === DETAILS));
});

test("only a time log a timer made is paused or resumed", async () => {
  const { run, sent } = details((request) =>
    timeLogDetails(request, "ada@example.com", { timerLog: false, type: "1" })
  );
  const results = [
    await run(call(pauseTimer, { time_log_id: MINE })),
    await run(call(resumeTimer, { time_log_id: MINE })),
  ];
  for (const result of results) {
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NotTheirTime
    );
    assert.equal(result.failure.why, "not_a_timer");
  }
  assert.ok(sent.every((each) => each.path === DETAILS));
});

test("the person's own time log is changed", async () => {
  const { run, sent } = details((request) =>
    timeLogDetails(request, "ada@example.com", BY_HAND)
  );
  const result = await run(call(updateTimeLog, { hours: 2, id: MINE }));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  // What it was comes back, so that it can be set back.
  assert.deepEqual(result.success.before, {
    approval: "notsubmitted",
    billable: true,
    date: "2026-03-05",
    employee: "ada@example.com",
    hours: 1.5,
    id: MINE,
    job: { id: "900000000000000002", name: "Release" },
    running: false,
  });
  assert.deepEqual(sent.at(-1)?.query, {
    billingStatus: "billable",
    dateFormat: "yyyy-MM-dd",
    hours: "2:00",
    timeLogId: MINE,
    user: "ada@example.com",
  });
});

const logged = (id: string) => ({
  date: "2026-03-05",
  hours: 1.5,
  id,
  job_name: "Release",
});

test("one colleague's time log among the person's own deletes none, though approved", async () => {
  const { run, sent } = standIn(
    (request) =>
      request.path === DETAILS
        ? timeLogDetails(
            request,
            request.query?.timelogId === THEIRS
              ? "grace@example.com"
              : "ada@example.com"
          )
        : DONE,
    gated
  );
  const result = await run(
    once(deleteTimeLogs, { time_logs: [logged(MINE), logged(THEIRS)] })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof NotTheirTime
  );
  assert.equal(sent.length, 2);
  assert.ok(sent.every((each) => each.path === DETAILS));
});

test("an approved change to one employee's time does not reach another's", async () => {
  const { run, sent } = standIn(
    (request) =>
      request.path === DETAILS
        ? timeLogDetails(request, "linus@example.com")
        : DONE,
    gated
  );
  const result = await run(
    once(updateTimeLogFor, {
      approval_now: "notsubmitted",
      date_now: "2026-03-05",
      employee: "grace@example.com",
      hours: 2,
      id: THEIRS,
      job_name_now: "Release",
    })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof NotTheirTime
  );
  assert.equal(result.failure.why, "other_employee");
  assert.ok(sent.every((each) => each.path === DETAILS));
});

for (const [which, more] of [
  ["its day is unreadable", { workDate: "someday" }],
  // Taken for 0 hours and not billable, either would be set back wrong.
  ["Zoho does not say how long it is", { hours: undefined }],
  ["Zoho does not say whether it is billable", { billingStatus: undefined }],
  ["its description is no text", { description: { text: "Audit" } }],
  ["it is a range without its times", { type: "1" }],
  // Read as a number, either would be midnight.
  ["a time of its range is empty", { fromTime: "", toTime: 600, type: "1" }],
  ["a time of its range is null", { fromTime: null, toTime: 600, type: "1" }],
] as const) {
  test(`a time log is not changed when ${which}, since what it was could not be handed back`, async () => {
    const { run, sent } = details((request) =>
      timeLogDetails(request, "ada@example.com", { ...BY_HAND, ...more })
    );
    const result = await run(call(updateTimeLog, { hours: 2, id: MINE }));
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NotTheirTime
    );
    assert.equal(result.failure.why, "unreadable");
    assert.ok(sent.every((each) => each.path === DETAILS));
  });
}
