// Time the person already sent for approval: what runs without asking leaves it alone, and says which
// function asks.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  AlreadySubmitted,
  NotTheirTime,
  pauseTimer,
  resumeTimer,
  startTimer,
  updateTimeLog,
  updateTimeLogFor,
} from "../src/contracts.ts";
import { gated, once } from "./gate.ts";
import {
  DETAILS,
  TIMESHEETS,
  standIn,
  timeLogDetails,
  zoho,
} from "./stand-in.ts";

const LOG = "900000000000000007";
const ME = "ada@example.com";
const DONE = zoho({ response: { result: [{ timeLogId: LOG }], status: 0 } });

const changesTo = [
  Effect.asVoid(call(updateTimeLog, { hours: 2, id: LOG })),
  Effect.asVoid(call(pauseTimer, { time_log_id: LOG })),
  Effect.asVoid(call(resumeTimer, { time_log_id: LOG })),
];

const inState = (approvalStatus: string | undefined) =>
  standIn((sent) =>
    sent.path === DETAILS ? timeLogDetails(sent, ME, { approvalStatus }) : DONE
  );

const runAll = async (state: string | undefined) => {
  const { run, sent } = inState(state);
  const results = await Promise.all(
    changesTo.map(async (each) => await run(each))
  );
  return { results, sent };
};

for (const state of ["notsubmitted", "draft", "rejected"]) {
  test(`the person's own time that is ${state} is changed, paused and resumed`, async () => {
    const { results, sent } = await runAll(state);
    for (const result of results) {
      assert.ok(result._tag === "Success", JSON.stringify(result));
    }
    assert.equal(sent.filter(({ method }) => method === "POST").length, 3);
  });
}

for (const [state, approval] of [
  ["pending", "pending"],
  ["approved", "approved"],
  [undefined, "not_said"],
  ["on hold", "not_said"],
] as const) {
  test(`time whose state is ${state ?? "missing"} is left alone, and the one that asks is named`, async () => {
    const { results, sent } = await runAll(state);
    for (const result of results) {
      assert.ok(
        result._tag === "Failure" && result.failure instanceof AlreadySubmitted
      );
      assert.equal(result.failure.approval, approval);
      assert.match(
        result.failure.message,
        /zoho-people::time-logs::update-for changes it/u
      );
    }
    assert.equal(sent.length, 3);
    assert.ok(sent.every(({ path }) => path === DETAILS));
  });
}

test("submitted time of the person's own is changed once they approved the call", async () => {
  const { run, sent } = standIn(
    (request) =>
      request.path === DETAILS
        ? timeLogDetails(request, ME, { approvalStatus: "pending" })
        : DONE,
    gated
  );
  const result = await run(
    once(updateTimeLogFor, {
      date_now: "2026-03-05",
      employee: ME,
      hours: 2,
      id: LOG,
      job_name_now: "Release",
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.before.approval, "pending");
  assert.equal(sent.at(-1)?.path, "/people/api/timetracker/edittimelog");
});

test("a timer that runs already is not resumed, and can be paused", async () => {
  const { run, sent } = standIn((request) =>
    request.path === DETAILS
      ? timeLogDetails(request, ME, { isCurrentlyRunning: true })
      : DONE
  );
  const resumed = await run(call(resumeTimer, { time_log_id: LOG }));
  assert.ok(
    resumed._tag === "Failure" && resumed.failure instanceof NotTheirTime
  );
  assert.equal(resumed.failure.why, "not_paused");
  assert.ok(sent.every(({ path }) => path === DETAILS));
  const paused = await run(call(pauseTimer, { time_log_id: LOG }));
  assert.ok(paused._tag === "Success", JSON.stringify(paused));
});

const week = (
  status: string,
  fromDate = "2026-03-02",
  toDate = "2026-03-08"
) => ({
  fromDate,
  recordId: "900000000000000017",
  status,
  timesheetName: "Week 10",
  toDate,
});

const startAmong = async (result: readonly unknown[]) => {
  const { run, sent } = standIn((request) =>
    request.path === TIMESHEETS
      ? zoho({ response: { result, status: 0 } })
      : DONE
  );
  return {
    result: await run(
      call(startTimer, { date: "2026-03-05", job_id: "900000000000000002" })
    ),
    sent,
  };
};

for (const [which, sheets] of [
  ["there is none", []],
  ["those over it are drafts or rejected", [week("Draft"), week("Rejected")]],
  [
    "the submitted ones are over other days",
    [
      week("Approved", "2026-02-23", "2026-03-04"),
      week("Pending", "2026-03-06"),
    ],
  ],
] as const) {
  test(`a timer starts on a day no submitted timesheet holds: ${which}`, async () => {
    const { result, sent } = await startAmong(sheets);
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.equal(sent.length, 2);
  });
}

for (const [which, sheets, approval] of [
  ["one is pending", [week("Draft"), week("Pending")], "pending"],
  [
    "one is approved",
    [week("Approved", "2026-03-05", "2026-03-05")],
    "approved",
  ],
  ["a state is unknown", [week("On hold")], "not_said"],
  ["a day is unreadable", [week("Draft", "someday")], "not_said"],
  [
    "there may be more than Zoho listed",
    Array.from({ length: 200 }, () => week("Draft")),
    "not_said",
  ],
] as const) {
  test(`no timer starts when ${which}`, async () => {
    const { result, sent } = await startAmong(sheets);
    assert.ok(
      result._tag === "Failure" && result.failure instanceof AlreadySubmitted
    );
    assert.equal(result.failure.approval, approval);
    assert.match(
      result.failure.message,
      /over 2026-03-05 .*zoho-people::time-logs::create-for/u
    );
    assert.deepEqual(
      sent.map(({ path }) => path),
      [TIMESHEETS]
    );
  });
}
