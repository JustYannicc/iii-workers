// Work from home, on duty, permissions, compensatory off and leave grants against a stand-in for
// connect and Zoho People, in the shapes Zoho documents (with made-up ids).
import assert from "node:assert/strict";

import { refusedWith } from "connect/testing";
import type { Sent } from "connect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  ServiceRefused,
  cancelOnDuty,
  createCompOff,
  createGrant,
  createOnDuty,
  createPermission,
  createRemoteWork,
  listCompOff,
  listGrants,
  listOnDuty,
  listPermissionTypes,
  listRemoteWork,
} from "../src/contracts.ts";
import { formOf, standIn, zoho } from "./stand-in.ts";

const EMPLOYEE =
  '{"response":{"result":[{"900000000000000001":[{"EmailID":"ada@example.com","Zoho_ID":900000000000000001}]}],"status":0}}';

test("work-from-home requests are read in the format the answer names", async () => {
  const { run, sent } = standIn(
    zoho({
      result: {
        dateFormat: "dd-MM-yyyy",
        requests: [
          {
            approvalStatus: 0,
            description: "Waiting for a delivery",
            employeeName: "Ada Lovelace",
            erecno: "900000000000000001",
            fromDate: "10-03-2026",
            recordId: "900000000000000020",
            toDate: "11-03-2026",
          },
        ],
      },
      status: 0,
    })
  );
  const result = await run(
    call(listRemoteWork, { from: "2026-03-01", to: "2026-03-31" })
  );
  assert.ok(
    result._tag === "Success",
    String(result._tag === "Failure" && result.failure)
  );
  assert.equal(sent[0]?.path, "/api/attendance/wfh/requests");
  assert.deepEqual(sent[0]?.query, {
    eDate: "31-Mar-2026",
    sDate: "01-Mar-2026",
  });
  assert.deepEqual(result.success.requests, [
    {
      approval_code: 0,
      description: "Waiting for a delivery",
      employee: { id: "900000000000000001", name: "Ada Lovelace" },
      from: "2026-03-10",
      id: "900000000000000020",
      to: "2026-03-11",
    },
  ]);
});

test("a work-from-home refusal Zoho writes at the top of its answer is ServiceRefused", async () => {
  const { run } = standIn(
    zoho({
      code: 8054,
      message: "The date range should be within 31 days",
      result: {},
      status: 1,
      uri: "/api/attendance/wfh/request",
    })
  );
  const result = await run(
    call(createRemoteWork, { from: "2026-03-01", to: "2026-03-02" })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceRefused
  );
  assert.deepEqual(refusedWith(result.failure), { code: "other", status: 200 });
  assert.ok(!result.failure.message.includes("within 31 days"));
});

test("on duty is asked for day by day in the organisation's format, by part of a day or by the hour", async () => {
  const { run, sent } = standIn(
    zoho({ message: "Success", result: {}, status: 0 })
  );
  await run(
    call(createOnDuty, {
      from: "2026-03-09",
      half: "second",
      part: "half",
      to: "2026-03-10",
      type_id: "900000000000000021",
    })
  );
  await run(
    call(createOnDuty, {
      end: "17:00",
      from: "2026-03-11",
      start: "09:00",
      to: "2026-03-11",
      type_id: "900000000000000021",
    })
  );
  assert.deepEqual(sent[0]?.query, {
    dataObj:
      '{"09-Mar-2026":{"dayTaken":1,"session":2},"10-Mar-2026":{"dayTaken":1,"session":2}}',
    endDate: "10-Mar-2026",
    odType: "900000000000000021",
    startDate: "09-Mar-2026",
    type: "addData",
    unit: "0",
  });
  assert.deepEqual(
    sent[1]?.query?.dataObj,
    '{"11-Mar-2026":{"ftime":540,"ttime":1020}}'
  );
  assert.equal(sent[1]?.query?.unit, "1");
});

test("on-duty requests come with the form id their cancelling needs", async () => {
  const { run, sent } = standIn((request: Sent) =>
    request.path.endsWith("cancelOD")
      ? zoho({ message: "Success", result: { status: "success" }, status: 0 })
      : zoho({
          result: {
            dateFormat: "dd-MM-yyyy",
            list: [
              {
                approvalStatus: "Approved",
                endDate: "09-03-2026",
                formId: "900000000000000022",
                recordId: "900000000000000023",
                startDate: "09-03-2026",
                totalDaysTaken: 1,
                type: "Client visit",
                unit: 0,
              },
            ],
          },
          status: 0,
        })
  );
  const listed = await run(
    call(listOnDuty, { from: "2026-03-01", to: "2026-03-31" })
  );
  assert.ok(listed._tag === "Success");
  assert.deepEqual(listed.success.requests, [
    {
      approval: "Approved",
      days: 1,
      form_id: "900000000000000022",
      from: "2026-03-09",
      id: "900000000000000023",
      to: "2026-03-09",
      type: "Client visit",
    },
  ]);
  await run(
    call(cancelOnDuty, {
      form_id: "900000000000000022",
      id: "900000000000000023",
    })
  );
  assert.deepEqual(sent[1]?.query, {
    formId: "900000000000000022",
    ODId: "900000000000000023",
  });
});

test("permission types say which apply and how much each allows", async () => {
  const { run } = standIn(
    zoho({
      result: {
        allPermissionList: {
          "900000000000000024": "Doctor",
          "900000000000000025": "Errand",
        },
        isApplicable: {
          "900000000000000024": {
            allowedTimeInSecs: 7200,
            maxAllowedInstance: 4,
            name: "Doctor",
          },
        },
      },
      status: 0,
    })
  );
  const result = await run(call(listPermissionTypes, {}));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.types, [
    {
      allowed_hours: 2,
      applicable: true,
      id: "900000000000000024",
      most_times: 4,
      name: "Doctor",
    },
    { applicable: false, id: "900000000000000025", name: "Errand" },
  ]);
});

test("a permission is applied for with the person's record id and minutes of the day", async () => {
  const { run, sent } = standIn((request: Sent) =>
    request.path.includes("forms")
      ? zoho(EMPLOYEE)
      : zoho({ message: "Success", status: 0 })
  );
  const result = await run(
    call(createPermission, {
      date: "2026-03-12",
      from: "14:00",
      reason: "Doctor",
      to: "15:30",
      type_id: "900000000000000024",
    })
  );
  assert.ok(
    result._tag === "Success",
    String(result._tag === "Failure" && result.failure)
  );
  assert.deepEqual(JSON.parse(String(sent.at(-1)?.query?.input)), {
    date: "12-Mar-2026",
    erecno: "900000000000000001",
    fromTime: 840,
    permissionId: "900000000000000024",
    reason: "Doctor",
    toTime: 930,
  });
});

test("compensatory off is listed with its balance, and asked for in days or hours", async () => {
  const listing = standIn(
    zoho(
      '{"data":[{"reason":"","unit":"FULL_DAY","leave_avail_info":{"leave_balance":1},"record_status":"BOOKABLE","approval_status":"APPROVED","expiry_date":"31-Dec-2026","compensatory_id":900000000000000026,"worked_day":{"worked_date":"07-Mar-2026"}}],"status":"success"}'
    )
  );
  const listed = await listing.run(call(listCompOff, {}));
  assert.ok(listed._tag === "Success");
  assert.deepEqual(listed.success.requests, [
    {
      approval: "APPROVED",
      balance: "1",
      expires: "2026-12-31",
      id: "900000000000000026",
      state: "BOOKABLE",
      unit: "FULL_DAY",
      worked: "2026-03-07",
    },
  ]);
  assert.equal(listing.sent[0]?.query?.data_select, "MINE");

  const asking = standIn((request: Sent) =>
    request.path.includes("forms")
      ? zoho(EMPLOYEE)
      : zoho({
          data: { compensatory_id: "900000000000000027" },
          status: "success",
        })
  );
  const asked = await asking.run(
    call(createCompOff, {
      hours: 3.5,
      reason: "Release night",
      worked: "2026-03-07",
    })
  );
  assert.ok(asked._tag === "Success");
  assert.deepEqual(asked.success, { id: "900000000000000027" });
  assert.deepEqual(formOf(asking.sent.at(-1)), {
    duration: "03:30",
    employee_zoho_id: "900000000000000001",
    reason: "Release night",
    unit: "Hours",
    worked_date: "07-Mar-2026",
  });
});

test("leave grants are listed from Zoho's first row and asked for with the person's record id", async () => {
  const listing = standIn(
    zoho({
      data: [
        {
          approval_status: "PENDING",
          effective_from_date: "01-Apr-2026",
          grant_count: 2,
          grant_id: "900000000000000028",
          leave_type: {
            day: true,
            id: "900000000000000029",
            name: "Study leave",
          },
        },
      ],
      status: "success",
    })
  );
  const listed = await listing.run(call(listGrants, {}));
  assert.ok(listed._tag === "Success");
  assert.equal(listing.sent[0]?.query?.offset, "1");
  assert.deepEqual(listed.success.grants, [
    {
      approval: "PENDING",
      count: 2,
      effective: "2026-04-01",
      id: "900000000000000028",
      type: { id: "900000000000000029", name: "Study leave" },
    },
  ]);

  const asking = standIn((request: Sent) =>
    request.path.includes("forms")
      ? zoho(EMPLOYEE)
      : zoho({ data: { id: "900000000000000030" }, status: "success" })
  );
  const asked = await asking.run(
    call(createGrant, {
      count: 2,
      effective: "2026-04-01",
      type_id: "900000000000000029",
    })
  );
  assert.ok(asked._tag === "Success");
  assert.deepEqual(formOf(asking.sent.at(-1)), {
    effective_from_date: "01-Apr-2026",
    employee_zoho_id: "900000000000000001",
    grant_count: "2",
    leave_type_id: "900000000000000029",
  });
});
