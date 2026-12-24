// Timers, timesheet decisions and the capabilities that wait for another route, against a
// stand-in for connect and Zoho People.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  NeedsAnotherRoute,
  cancelLeaveDays,
  changeSetting,
  decideRequest,
  decideTimesheet,
  endBreak,
  getTimer,
  pauseTimer,
  resumeTimer,
  startBreak,
  startTimer,
  withdrawTimesheet,
} from "../src/contracts.ts";
import { DETAILS, standIn, timeLogDetails, zoho } from "./stand-in.ts";

test("the running timer is read with its job, its time log and how long it has run", async () => {
  const { run, sent } = standIn(
    zoho({
      response: {
        message: "Running Timer information fetched successfully",
        result: {
          diff: 1800,
          isRunning: true,
          jobId: "900000000000000002",
          jobName: "Release",
          taskName: "Review",
          timelogId: "900000000000000007",
          totaltime: 5400,
          workDate: "2026-03-05",
        },
        status: 0,
      },
    })
  );
  const result = await run(call(getTimer, {}));
  assert.ok(
    result._tag === "Success",
    String(result._tag === "Failure" && result.failure)
  );
  assert.equal(
    sent[0]?.path,
    "/people/api/timetracker/getcurrentlyrunningtimer"
  );
  assert.deepEqual(result.success, {
    timer: {
      date: "2026-03-05",
      hours: 1.5,
      job: { id: "900000000000000002", name: "Release" },
      running_for_seconds: 1800,
      time_log_id: "900000000000000007",
      work_item: "Review",
    },
  });
});

test("no timer running is an empty answer, not a failure", async () => {
  const { run } = standIn(
    zoho({ response: { message: "No timer", status: 0 } })
  );
  const result = await run(call(getTimer, {}));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {});
});

test("a timer starts for the signed-in person on a job, and pauses and resumes by its time log", async () => {
  const { run, sent } = standIn((request) => {
    if (request.path === DETAILS) {
      return timeLogDetails(request, "Ada@Example.com");
    }
    return request.query?.timer === "start" &&
      request.query.timeLogId === undefined
      ? zoho({
          response: {
            result: [{ timeLogId: "900000000000000018" }],
            status: 0,
          },
        })
      : zoho({ response: { message: "Timer Paused successfully", status: 0 } });
  });
  const started = await run(
    call(startTimer, {
      date: "2026-03-05",
      job_id: "900000000000000002",
      work_item: "Review",
    })
  );
  assert.ok(started._tag === "Success");
  assert.deepEqual(started.success, { time_log_id: "900000000000000018" });
  assert.deepEqual(sent[0]?.query, {
    billingStatus: "billable",
    dateFormat: "yyyy-MM-dd",
    jobId: "900000000000000002",
    timer: "start",
    user: "ada@example.com",
    workDate: "2026-03-05",
    workItem: "Review",
  });
  await run(call(pauseTimer, { time_log_id: "900000000000000018" }));
  await run(call(resumeTimer, { time_log_id: "900000000000000018" }));
  assert.deepEqual(
    sent.slice(1).map((each) => each.query),
    [
      { timelogId: "900000000000000018" },
      { timeLogId: "900000000000000018", timer: "stop" },
      { timelogId: "900000000000000018" },
      { timeLogId: "900000000000000018", timer: "start" },
    ]
  );
});

test("a timesheet is approved or rejected, with per-log decisions when given", async () => {
  const { run, sent } = standIn(
    zoho({
      response: { result: { timesheetId: "900000000000000010" }, status: 0 },
    })
  );
  const result = await run(
    call(decideTimesheet, {
      comment: "One day is off",
      decision: "approved",
      id: "900000000000000010",
      time_logs: { "900000000000000009": "rejected" },
    })
  );
  assert.ok(result._tag === "Success");
  assert.equal(sent[0]?.path, "/people/api/timetracker/approvetimesheet");
  assert.deepEqual(sent[0]?.query, {
    approvalStatus: "approved",
    comments: "One day is off",
    timeLogs: '{"900000000000000009":"rejected"}',
    timesheetId: "900000000000000010",
  });
});

test("what Zoho's API does not offer refuses with its route named, and sends nothing", async () => {
  const { run, sent } = standIn(zoho({}));
  const results = await Promise.all([
    run(Effect.asVoid(call(startBreak, {}))),
    run(Effect.asVoid(call(endBreak, {}))),
    run(
      Effect.asVoid(
        call(decideRequest, { decision: "approved", id: "1", kind: "leave" })
      )
    ),
    run(Effect.asVoid(call(withdrawTimesheet, { id: "1" }))),
    run(
      Effect.asVoid(call(cancelLeaveDays, { days: ["2026-03-06"], id: "1" }))
    ),
    run(
      Effect.asVoid(
        call(changeSetting, {
          area: "breaks",
          change: "Lunch break from 12:00",
        })
      )
    ),
  ]);
  for (const result of results) {
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NeedsAnotherRoute
    );
    assert.match(
      result.failure.message,
      /Planned route: iii's browser worker on Zoho People's own page/u
    );
  }
  assert.equal(sent.length, 0);
});
