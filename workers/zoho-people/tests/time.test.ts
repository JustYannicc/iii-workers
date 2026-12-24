// Time tracking against a stand-in for connect and Zoho People.
import assert from "node:assert/strict";

import { call, serve } from "iii-effect";
import { GateStandIn } from "person-approval/testing";
import { test } from "vitest";

import {
  createTimeLog,
  createTimeLogFor,
  createTimesheet,
  deleteTimeLogs,
  describeUpdateFor,
  listJobs,
  listTimeLogs,
  NeedsPersonApproval,
  updateTimeLog,
  updateTimeLogFor,
} from "../src/contracts.ts";
import { DETAILS, standIn, timeLogDetails, zoho } from "./stand-in.ts";

const TIME_LOGS = {
  response: {
    message: "Data fetched successfully",
    result: [
      {
        approvalStatus: "notsubmitted",
        billingStatus: "billable",
        clientId: "900000000000000005",
        clientName: "Acme",
        description: "Reviewed the release",
        employeeMailId: "ada@example.com",
        fromTime: 495,
        hours: "03:45",
        isCurrentlyRunning: false,
        jobId: "900000000000000002",
        jobName: "Release",
        projectId: "900000000000000003",
        projectName: "Platform",
        taskName: "Review",
        timelogId: "900000000000000007",
        toTime: 720,
        totaltime: 13_500,
        type: "1",
        workDate: "2026-03-05",
      },
      {
        billingStatus: "non-billable",
        hours: "01:30",
        jobId: "900000000000000008",
        jobName: "Meetings",
        timelogId: "900000000000000009",
        type: "0",
        workDate: "2026-03-05",
      },
    ],
    status: 0,
    uri: "/api/timetracker/gettimelogs",
  },
};

test("time logs are asked for in ISO dates for the signed-in person, with job, project and client", async () => {
  const { run, sent } = standIn(zoho(TIME_LOGS));
  const result = await run(
    call(listTimeLogs, {
      from: "2026-03-01",
      project_id: "900000000000000003",
      to: "2026-03-07",
    })
  );
  assert.ok(
    result._tag === "Success",
    String(result._tag === "Failure" && result.failure)
  );
  assert.equal(sent[0]?.path, "/people/api/timetracker/gettimelogs");
  assert.deepEqual(sent[0]?.query, {
    dateFormat: "yyyy-MM-dd",
    fromDate: "2026-03-01",
    limit: "200",
    projectId: "900000000000000003",
    toDate: "2026-03-07",
    user: "ada@example.com",
  });
  assert.deepEqual(result.success, {
    more: false,
    time_logs: [
      {
        approval: "notsubmitted",
        billable: true,
        client: { id: "900000000000000005", name: "Acme" },
        date: "2026-03-05",
        description: "Reviewed the release",
        employee: "ada@example.com",
        from: "08:15",
        hours: 3.75,
        id: "900000000000000007",
        job: { id: "900000000000000002", name: "Release" },
        project: { id: "900000000000000003", name: "Platform" },
        running: false,
        to: "12:00",
        work_item: "Review",
      },
      {
        billable: false,
        date: "2026-03-05",
        hours: 1.5,
        id: "900000000000000009",
        job: { id: "900000000000000008", name: "Meetings" },
        running: false,
      },
    ],
  });
});

test("more than a month of time logs is refused before anything is sent, as Zoho would", async () => {
  const { run, sent } = standIn(zoho(TIME_LOGS));
  const result = await run(
    call(listTimeLogs, { from: "2026-03-01", to: "2026-04-15" })
  );
  assert.ok(result._tag === "Failure");
  assert.deepEqual(sent, []);
});

test("logging time sends hours or a range, never both", async () => {
  const { run, sent } = standIn(
    zoho({
      response: { result: [{ timeLogId: "900000000000000011" }], status: 0 },
    })
  );
  const logged = await run(
    call(createTimeLog, {
      billable: false,
      date: "2026-03-05",
      description: "Release review",
      hours: 2.5,
      job_id: "900000000000000002",
    })
  );
  assert.ok(logged._tag === "Success");
  assert.deepEqual(logged.success, { id: "900000000000000011" });
  assert.equal(sent[0]?.method, "POST");
  assert.deepEqual(sent[0]?.query, {
    billingStatus: "non-billable",
    dateFormat: "yyyy-MM-dd",
    description: "Release review",
    hours: "2.5",
    jobId: "900000000000000002",
    user: "ada@example.com",
    workDate: "2026-03-05",
  });
  const wrong = [
    { from: "08:00", hours: 1, to: "09:00" },
    { from: "08:00" },
    {},
    { from: "10:00", to: "09:00" },
  ];
  const refused = await Promise.all(
    wrong.map(
      async (each) =>
        await run(
          call(createTimeLog, { date: "2026-03-05", job_id: "1", ...each })
        )
    )
  );
  for (const [index, each] of refused.entries()) {
    assert.ok(each._tag === "Failure", JSON.stringify(wrong[index]));
  }
  assert.equal(sent.length, 1);
});

const LOGGED = zoho({
  response: { result: [{ timeLogId: "900000000000000011" }], status: 0 },
});
const time = { date: "2026-03-05", hours: 1, job_id: "1" };
const theirs = { ...time, employee: "grace@example.com" };
const change = { employee: "grace@example.com", hours: 2, id: "7" };
const gate = new GateStandIn();
const fromSession = { metadata: { __harness_session: "s_1" } };

test("the person's own functions refuse another employee, and log nothing", async () => {
  const { run, sent } = standIn(LOGGED);
  const refused = [
    await run(call(createTimeLog, theirs)),
    await run(call(updateTimeLog, change)),
  ];
  assert.deepEqual(
    refused.map(({ _tag }) => _tag),
    ["Failure", "Failure"]
  );
  assert.deepEqual(sent, []);
});

test("another employee's time is logged and changed only once the person approved exactly that", async () => {
  gate.clear();
  const { run, sent } = standIn(
    (request) =>
      request.path === DETAILS
        ? timeLogDetails(request, "grace@example.com")
        : LOGGED,
    { caller: "harness", others: serve(gate.consume) }
  );
  const refused = [
    await run(call(createTimeLogFor, theirs, fromSession)),
    await run(call(updateTimeLogFor, change, fromSession)),
  ];
  for (const result of refused) {
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NeedsPersonApproval
    );
  }
  assert.equal(sent.length, 0);
  gate.allow(createTimeLogFor, theirs, "s_1");
  gate.allow(updateTimeLogFor, change, "s_1");
  const done = [
    await run(call(createTimeLogFor, theirs, fromSession)),
    await run(call(updateTimeLogFor, change, fromSession)),
  ];
  assert.deepEqual(
    done.map(({ _tag }) => _tag),
    ["Success", "Success"]
  );
  assert.deepEqual(
    sent
      .filter((each) => each.method === "POST")
      .map((each) => each.query?.user),
    ["grace@example.com", "grace@example.com"]
  );
});

test("the person approving a change to another's time reads what changes", async () => {
  const { run } = standIn(LOGGED);
  const line = await run(
    call(describeUpdateFor, {
      arguments: { ...change, billable: false, description: "Audit" },
    })
  );
  assert.ok(line._tag === "Success");
  assert.match(
    JSON.stringify(line.success),
    /Change grace@example\.com's time log 7 in Zoho People to: 2 hours, not billable, description \\"Audit\\"; from the default account/u
  );
});

test("deleting time logs sends their ids in one request", async () => {
  const { run, sent } = standIn((request) =>
    request.path === DETAILS
      ? timeLogDetails(request, "ada@example.com")
      : zoho({
          response: { message: "Timelog(s) deleted successfully", status: 0 },
        })
  );
  const result = await run(call(deleteTimeLogs, { ids: ["1", "2", "1"] }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { deleted: 2 });
  assert.deepEqual(
    sent.map((each) => each.query),
    [{ timelogId: "1" }, { timelogId: "2" }, { timeLogId: "1,2" }]
  );
});

test("jobs come with their project and client, and say when there are more", async () => {
  const { run, sent } = standIn(
    zoho({
      data: [
        {
          billable_status: "BILLABLE",
          client: { id: "900000000000000005", name: "Acme" },
          end_date: "30-Sep-2026",
          estimated_hours: "17:00",
          id: "900000000000000002",
          name: "Release",
          project: { id: "900000000000000003", name: "Platform" },
          start_date: "28-Sep-2026",
          status: "IN_PROGRESS",
          total_logged_hours: "05:00",
        },
      ],
      is_next_available: true,
      status: "success",
    })
  );
  const result = await run(
    call(listJobs, { search: "Rel", status: "in-progress" })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(sent[0]?.query, {
    include_client_details: "true",
    include_logged_hours: "true",
    job_status: "IN_PROGRESS",
    search_match_type: "CONTAINS",
    search_text: "Rel",
  });
  assert.deepEqual(result.success, {
    jobs: [
      {
        billable: true,
        client: { id: "900000000000000005", name: "Acme" },
        end: "2026-09-30",
        estimated_hours: 17,
        id: "900000000000000002",
        logged_hours: 5,
        name: "Release",
        project: { id: "900000000000000003", name: "Platform" },
        start: "2026-09-28",
        status: "IN_PROGRESS",
      },
    ],
    more: true,
  });
});

test("a timesheet is created for the range and sent for approval when asked", async () => {
  const { run, sent } = standIn(
    zoho({
      response: { result: { timesheetId: ["900000000000000010"] }, status: 0 },
    })
  );
  const result = await run(
    call(createTimesheet, {
      from: "2026-03-02",
      name: "Week 10",
      submit: true,
      to: "2026-03-06",
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { ids: ["900000000000000010"] });
  assert.deepEqual(sent[0]?.query, {
    dateFormat: "yyyy-MM-dd",
    fromDate: "2026-03-02",
    sendforApproval: "true",
    timesheetName: "Week 10",
    toDate: "2026-03-06",
    user: "ada@example.com",
  });
});
