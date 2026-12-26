// Work from home, on duty, permissions, compensatory off and leave grants against a stand-in for
// connect and Zoho People, in the shapes Zoho documents (with made-up ids).
import assert from "node:assert/strict";

import { refusedWith } from "connect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  ServiceRefused,
  createOnDuty,
  createRemoteWork,
  listCompOff,
  listGrants,
  listOnDuty,
  listPermissionTypes,
  listRemoteWork,
} from "../src/contracts.ts";
import { gated, once } from "./gate.ts";
import { standIn, zoho } from "./stand-in.ts";
import { TYPE, world } from "./there.ts";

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

test.each([301, 302, 303, 307, 308])(
  "a read answered with a %i is a refusal, and nothing is read elsewhere",
  async (status) => {
    const { run, sent } = standIn({
      ...zoho({ result: { requests: [] }, status: 0 }, status),
      headers: { location: "https://files.example.com/made-up" },
    });
    const result = await run(
      call(listRemoteWork, { from: "2026-03-01", to: "2026-03-31" })
    );
    assert.ok(result._tag === "Failure");
    assert.equal(refusedWith(result.failure)?.status, status);
    assert.deepEqual(
      sent.map(({ redirects }) => redirects),
      ["none"]
    );
  }
);

test("a work-from-home refusal Zoho writes at the top of its answer is ServiceRefused", async () => {
  const { run } = standIn(
    zoho({
      code: 8054,
      message: "The date range should be within 31 days",
      result: {},
      status: 1,
      uri: "/api/attendance/wfh/request",
    }),
    gated
  );
  const result = await run(
    once(createRemoteWork, { from: "2026-03-01", to: "2026-03-02" })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceRefused
  );
  assert.deepEqual(refusedWith(result.failure), { code: "other", status: 200 });
  assert.ok(!result.failure.message.includes("within 31 days"));
});

test("on duty by the hour asks for the same hours of each day", async () => {
  const { run, sent } = standIn(
    (request) =>
      request.method === "GET"
        ? world()(request)
        : zoho({ message: "Success", result: {}, status: 0 }),
    gated
  );
  const asked = await run(
    once(createOnDuty, {
      end: "17:00",
      from: "2026-03-11",
      start: "09:00",
      to: "2026-03-11",
      type_id: TYPE,
      type_name: "Vacation",
    })
  );
  assert.ok(asked._tag === "Success");
  assert.equal(
    sent[1]?.query?.dataObj,
    '{"11-Mar-2026":{"ftime":540,"ttime":1020}}'
  );
  assert.equal(sent[1]?.query?.unit, "1");
});

test("on-duty requests come with the form id their cancelling needs", async () => {
  const { run } = standIn(
    zoho({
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

test("compensatory off is listed with its balance", async () => {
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
});

test("leave grants are listed from Zoho's first row", async () => {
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
});
