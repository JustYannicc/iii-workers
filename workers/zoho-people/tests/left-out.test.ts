// Incomplete lists keep their readable rows and Zoho's pagination.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  listTimeLogs,
  listTimesheets,
  listJobs,
  listClients,
  listProjects,
  listAttendance,
  listEntries,
  listLeave,
  listHolidays,
  listRemoteWork,
  listOnDuty,
  listOnDutyTypes,
  listPermissionTypes,
  listPermissions,
  listCompOff,
  listGrants,
} from "../src/contracts.ts";
import { standIn, zoho } from "./stand-in.ts";

const range = { from: "2026-03-01", to: "2026-03-07" };

test("an unknown duration, zero and a duration in seconds remain distinct", async () => {
  const row = { jobId: "12", jobName: "Planning", workDate: range.from };
  const { run } = standIn(
    zoho({
      response: {
        isNextAvailable: true,
        result: [
          { ...row, timelogId: "1", hours: "-", totaltime: "unknown" },
          { ...row, timelogId: "2", totaltime: 0 },
          { ...row, timelogId: "3", hours: "-", totaltime: 5400 },
          { ...row, timelogId: "4", hours: "00:00", totaltime: 3600 },
          {},
          { ...row, timelogId: "5", jobName: "-" },
        ],
      },
    })
  );
  const read = await run(call(listTimeLogs, range));
  assert.ok(read._tag === "Success");
  assert.deepEqual(
    read.success.time_logs.map((log) => log.hours),
    [null, 0, 1.5, 0]
  );
  assert.equal(read.success.left_out, 2);
  assert.equal(read.success.more, true);
});

test("an unreadable day counts once inside a kept record, a missing record counts once", async () => {
  const record = {
    days: {
      "02-Mar-2026": { holiday_count: 1, leave_count: 1 },
      "03-Mar-2026": {},
    },
    employee: { zoho_id: "22" },
    from_date: "02-Mar-2026",
    to_date: "03-Mar-2026",
    holiday_id: "9",
    holiday_name: "Spring",
    leave_id: "8",
    leave_type: { name: "Rest", id: "2", unit: "Days", type: "PAID" },
  };
  const { run } = standIn(zoho({ data: [record, {}] }));
  const read = await run(
    Effect.all([
      call(listLeave, { ...range, limit: 2 }),
      call(listHolidays, { ...range, limit: 2 }),
    ])
  );
  assert.ok(read._tag === "Success");
  const [leave, holiday] = read.success;
  for (const page of [leave, holiday]) {
    assert.equal(page.more, true);
    assert.equal(page.left_out, 2);
  }
  const days = [{ count: 1, date: "2026-03-02" }];
  assert.deepEqual(leave.leave[0]?.days, days);
  assert.deepEqual(holiday.holidays[0]?.days, days);
});

test("unreadable rows count even when the page looks empty", async () => {
  const { run } = standIn(
    zoho({
      data: [{}],
      response: { result: [{}] },
      result: {
        requests: [null, {}],
        list: [{}, false],
        odTypes: { "1": "-" },
        allPermissionList: { x: "Late" },
      },
    })
  );
  const result = await run(
    Effect.all([
      call(listJobs, {}),
      call(listClients, {}),
      call(listProjects, {}),
      call(listTimesheets, {}),
      call(listCompOff, {}),
      call(listGrants, {}),
      call(listOnDutyTypes, {}),
      call(listPermissionTypes, {}),
      call(listRemoteWork, range),
      call(listOnDuty, range),
      call(listPermissions, range),
    ])
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.map((page) => page.left_out),
    [1, 1, 1, 1, 1, 1, 1, 1, 2, 2, 2]
  );
});

test("attendance reports and entries count dates they could not read", async () => {
  const { run } = standIn((request) =>
    request.path.endsWith("getUserReport")
      ? zoho({ unknown: {} })
      : zoho({ data: [{ entry_id: "1", origin_day: "-" }] })
  );
  const result = await run(
    Effect.all([call(listAttendance, range), call(listEntries, range)])
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, [
    { days: [], left_out: 1 },
    { entries: [], left_out: 1 },
  ]);
});
