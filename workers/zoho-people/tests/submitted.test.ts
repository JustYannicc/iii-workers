// Time the person already sent for approval: what runs without asking leaves it alone, and says which
// function asks.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  AlreadySubmitted,
  NotTheirTime,
  NotWhatWasApproved,
  createTimeLog,
  ServiceRefused,
  deleteTimeLogs,
  deleteTimesheet,
  describeDeleteTimesheet,
  describeUpdateFor,
  pauseTimer,
  resumeTimer,
  startTimer,
  updateTimeLog,
  updateTimeLogFor,
} from "../src/contracts.ts";
import { gated, lineOf, once } from "./gate.ts";
import {
  BY_HAND,
  DETAILS,
  TIMESHEETS,
  standIn,
  timeLogDetails,
  zoho,
} from "./stand-in.ts";
import { world } from "./there.ts";

const LOG = "900000000000000007";
const ME = "ada@example.com";
const DONE = zoho({ response: { result: [{ timeLogId: LOG }], status: 0 } });

const changesTo = [
  Effect.asVoid(call(updateTimeLog, { description: "Audit", id: LOG })),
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
    }
    const said = results.map(({ _tag, ...result }) =>
      "failure" in result ? String(result.failure) : _tag
    );
    assert.match(
      said[0] ?? "",
      /zoho-people::time-logs::update-for changes it.*; Zoho may still refuse it/u
    );
    // That one can pause and resume nothing.
    for (const timer of said.slice(1)) {
      assert.match(timer, /withdraws the timesheet in Zoho People first/u);
      assert.doesNotMatch(timer, /update-for/u);
    }
    assert.equal(sent.length, 3);
    assert.ok(sent.every(({ path }) => path === DETAILS));
  });
}

const EDIT = "/people/api/timetracker/edittimelog";

const approvedCall = async (
  approvalStatus: string | undefined,
  approval_now: "approved" | "notsubmitted" | "pending"
) => {
  const { run, sent } = standIn(
    (request) =>
      request.path === DETAILS
        ? timeLogDetails(request, ME, { ...BY_HAND, approvalStatus })
        : DONE,
    gated
  );
  const changed = await run(
    once(updateTimeLogFor, {
      approval_now,
      date_now: "2026-03-05",
      employee: ME,
      hours: 2,
      id: LOG,
      job_name_now: "Release",
    })
  );
  const deleted = await run(
    once(deleteTimeLogs, {
      time_logs: [
        {
          date: "2026-03-05",
          hours: 1.5,
          id: LOG,
          job_name: "Release",
        },
      ],
    })
  );
  return {
    failures: [changed, deleted].flatMap((result) =>
      result._tag === "Failure" ? [result.failure] : []
    ),
    posts: sent.flatMap(({ method, path }) =>
      method === "POST" ? [path] : []
    ),
  };
};

test("submitted time is changed once the person read that it is, and never deleted", async () => {
  const cases = [
    ["pending", "pending"],
    ["Approved", "approved"],
    // What the person did not read, or Zoho does not say.
    ["pending", "notsubmitted"],
    ["approved", "notsubmitted"],
    [undefined, "notsubmitted"],
    ["on hold", "notsubmitted"],
  ] as const;
  const ran = await Promise.all(
    cases.map(async ([there, read]) => await approvedCall(there, read))
  );
  assert.deepEqual(
    ran.map(({ posts }) => posts),
    [[EDIT], [EDIT], [], [], [], []]
  );
  assert.deepEqual(
    ran.map(({ failures }) =>
      failures.map((failure) =>
        failure instanceof NotWhatWasApproved
          ? failure.reason
          : failure instanceof AlreadySubmitted && failure.approval
      )
    ),
    [
      ["pending"],
      ["approved"],
      ["reads_otherwise", "pending"],
      ["reads_otherwise", "approved"],
      ["not_found", "not_said"],
      ["reads_otherwise", "not_said"],
    ]
  );
  for (const { failures } of ran) {
    assert.match(
      String(failures.at(-1)),
      /Its timesheet has to go first: zoho-people::timesheets::delete deletes that/u
    );
  }
});

const SHEET = "900000000000000017";

/** An approved deletion of a timesheet Zoho has in this state, and what Zoho answers to it. */
const deletedSheet = async (
  status: string | undefined,
  result?: { readonly timesheetId: readonly string[] },
  totalHours?: number
) => {
  const there = world();
  const { run, sent } = standIn((request) => {
    if (request.method === "POST") {
      return zoho({ response: { result, status: 0 } });
    }
    return request.path === "/people/api/timetracker/gettimesheetdetails"
      ? zoho({
          response: {
            result: {
              details: {
                employeeMailId: ME,
                fromDate: "2026-03-02",
                listName: "Week 10",
                recordId: SHEET,
                status,
                toDate: "2026-03-06",
                totalHours,
              },
              tsArr: [],
            },
            status: 0,
          },
        })
      : there(request);
  }, gated);
  const ran = await run(
    once(deleteTimesheet, {
      employee: ME,
      from: "2026-03-02",
      // 4 hours and 20 minutes, as the list rounds it.
      hours_now: 4.33,
      id: SHEET,
      name: "Week 10",
      status_now: "approved",
      to: "2026-03-06",
    })
  );
  return { posts: sent.filter(({ method }) => method === "POST").length, ran };
};

test("a timesheet is deleted only in the state and with the hours the person read", async () => {
  const gone = { timesheetId: [SHEET] };
  const [right, pending, unsaid, more, unheard] = await Promise.all([
    deletedSheet("Approved", gone, 260),
    deletedSheet("pending", gone, 260),
    deletedSheet(undefined, gone, 260),
    deletedSheet("approved", gone, 261),
    deletedSheet("approved", gone),
  ]);
  assert.ok(right.ran._tag === "Success", JSON.stringify(right.ran));
  for (const [{ posts, ran }, reason] of [
    [pending, "reads_otherwise"],
    [unsaid, "not_found"],
    [more, "reads_otherwise"],
    [unheard, "not_found"],
  ] as const) {
    assert.ok(
      ran._tag === "Failure" && ran.failure instanceof NotWhatWasApproved
    );
    assert.deepEqual([ran.failure.reason, posts], [reason, 0]);
  }
});

test("a timesheet with a name of Zoho's own and a long address has a line that fits", async () => {
  const employee = "alexandra.isabella.montgomery-fitzgera@example.com";
  assert.equal(employee.length, 50);
  const lines = await Promise.all(
    [{}, { account: "work" }].map(
      async (more) =>
        await lineOf(describeDeleteTimesheet, {
          ...more,
          employee,
          from: "2026-03-02",
          hours_now: 42.5,
          id: SHEET,
          name: "Weekly Timesheet (02-Mar-2026 - 08-Mar-2026)",
          status_now: "pending",
          to: "2026-03-08",
        })
    )
  );
  for (const line of lines) {
    assert.match(line, /^Delete FOR GOOD the SUBMITTED .* 42:30 hours that/u);
  }
});

/** Zoho's answer that it left the timesheet where it is, and why. */
const skipped = (code: number) => ({
  skippedInfo: [{ code, message: "Permission Denied", timesheetId: [SHEET] }],
  timesheetId: [],
});

test("a timesheet Zoho leaves where it is comes back as refused, though Zoho answers success", async () => {
  const ran = await Promise.all([
    deletedSheet("approved", skipped(9000), 260),
    deletedSheet("approved", skipped(9009), 260),
    deletedSheet("approved", undefined, 260),
  ]);
  assert.deepEqual(
    ran.map(({ ran: one }) => {
      if (one._tag === "Success") {
        return "deleted";
      }
      return one.failure instanceof ServiceRefused
        ? one.failure.code
        : one.failure._tag;
    }),
    ["9000", "other", "UnexpectedAnswer"]
  );
});

const lineFor = async (approval_now: "approved" | "draft" | "pending") =>
  await lineOf(describeUpdateFor, {
    approval_now,
    date_now: "2026-03-05",
    employee: ME,
    hours: 1.33,
    id: LOG,
    job_name_now: "Release",
  });

test("the person reads that time is submitted or approved", async () => {
  const [approved, draft, pending] = await Promise.all([
    lineFor("approved"),
    lineFor("draft"),
    lineFor("pending"),
  ]);
  assert.match(approved, /'s APPROVED time log of .*: 1:20 hours/u);
  assert.match(pending, /'s SUBMITTED time log of/u);
  assert.match(draft, /'s time log of/u);
});

for (const [what, more, isKept] of [
  ["length", { hours: 2 }, false],
  ["range", { from: "08:00", to: "09:00" }, false],
  ["day", { date: "2026-03-06" }, false],
  [
    "job and words",
    { description: "Audit", job_id: "900000000000000002" },
    true,
  ],
] as const) {
  test(`the ${what} of a time log a timer made ${isKept ? "may change" : "stays"}`, async () => {
    const { run, sent } = inState("notsubmitted");
    const result = await run(call(updateTimeLog, { id: LOG, ...more }));
    if (isKept) {
      assert.ok(result._tag === "Success", JSON.stringify(result));
      return;
    }
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NotTheirTime
    );
    assert.equal(result.failure.why, "made_by_a_timer");
    assert.ok(sent.every(({ path }) => path === DETAILS));
  });
}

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

/** Each thing that puts time on a day, with these timesheets there. */
const onDayAmong = async (sheets: readonly unknown[]) =>
  await Promise.all(
    [
      Effect.asVoid(
        call(startTimer, { date: "2026-03-05", job_id: "900000000000000002" })
      ),
      Effect.asVoid(
        call(createTimeLog, { date: "2026-03-05", hours: 1, job_id: "1" })
      ),
      Effect.asVoid(call(updateTimeLog, { date: "2026-03-05", id: LOG })),
    ].map(async (each) => {
      const { run, sent } = standIn((request) => {
        if (request.path === DETAILS) {
          return timeLogDetails(request, ME, {
            ...BY_HAND,
            workDate: "2026-04-20",
          });
        }
        return request.path === TIMESHEETS
          ? zoho({ response: { result: sheets, status: 0 } })
          : DONE;
      });
      return {
        posts: sent,
        result: await run(each),
      };
    })
  );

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
  test(`time goes on a day no submitted timesheet holds: ${which}`, async () => {
    for (const { posts, result } of await onDayAmong(sheets)) {
      assert.ok(result._tag === "Success", JSON.stringify(result));
      assert.equal(posts.at(-1)?.method, "POST");
    }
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
  test(`no timer starts and no time goes on a day when ${which}`, async () => {
    for (const { posts, result } of await onDayAmong(sheets)) {
      assert.ok(
        result._tag === "Failure" && result.failure instanceof AlreadySubmitted
      );
      assert.equal(result.failure.approval, approval);
      assert.match(
        result.failure.message,
        /over 2026-03-05 .*zoho-people::time-logs::create-for/u
      );
      assert.ok(posts.every(({ method }) => method === "GET"));
    }
  });
}
