// Leave, holidays and employee records against a stand-in for connect and Zoho People.
import assert from "node:assert/strict";
import { test } from "node:test";

import type { Sent } from "connect/testing";
import { call } from "iii-effect";

import {
  cancelLeave,
  createLeave,
  getEmployee,
  leaveBalance,
  listHolidays,
  listLeave,
} from "../src/contracts.ts";
import { formOf, standIn, zoho } from "./stand-in.ts";

// The employee form's answer, as Zoho writes it: the record id as a bare 18-digit number.
const EMPLOYEE =
  '{"response":{"result":[{"900000000000000001":[{"EmailID":"ada@example.com","Employeestatus":"Active","Zoho_ID":900000000000000001,"FirstName":"Ada","LastName":"Lovelace","EmployeeID":"HRM02","Department":"Engineering","Designation":"Engineer","LocationName":"Springfield","Reporting_To":"Grace Hopper 1"}]}],"message":"Data fetched successfully","uri":"/api/forms/employee/getRecords","status":0}}';

await test("the employee record is found by the signed-in email, and its id keeps every digit", async () => {
  const { run, sent } = standIn(zoho(EMPLOYEE));
  const result = await run(call(getEmployee, {}));
  assert.ok(
    result._tag === "Success",
    String(result._tag === "Failure" && result.failure)
  );
  assert.deepEqual(sent[0]?.query, {
    searchColumn: "EMPLOYEEMAILALIAS",
    searchValue: "ada@example.com",
  });
  assert.deepEqual(result.success, {
    department: "Engineering",
    designation: "Engineer",
    email: "ada@example.com",
    employee_id: "HRM02",
    first_name: "Ada",
    id: "900000000000000001",
    last_name: "Lovelace",
    location: "Springfield",
    reporting_to: "Grace Hopper 1",
    status: "Active",
  });
});

await test("a balance finds the employee's record, then reads the leave report for it", async () => {
  const { run, sent } = standIn((request: Sent) =>
    request.path.includes("forms")
      ? zoho(EMPLOYEE)
      : zoho(
          '{"employeeName":"Ada Lovelace","employeeId":"HRM02","leavetypes":[{"unit":"Day","leavetypeName":"Vacation","taken":-0,"available":13.5,"type":"Paid","leavetypeID":90000000000000012},{"unit":"Hour","leavetypeName":"Doctor","taken":2,"available":6,"type":"Unpaid","leavetypeID":90000000000000013}]}'
        )
  );
  const result = await run(call(leaveBalance, { until: "2026-12-31" }));
  assert.ok(
    result._tag === "Success",
    String(result._tag === "Failure" && result.failure)
  );
  assert.deepEqual(sent[1]?.path, "/people/api/v2/leavetracker/reports/user");
  assert.deepEqual(sent[1]?.query, {
    employee: "900000000000000001",
    to: "31-Dec-2026",
  });
  const again = await run(call(leaveBalance, {}));
  assert.ok(again._tag === "Success");
  assert.equal(sent.length, 3, "the record id is looked up once");
  assert.deepEqual(result.success.balances, [
    {
      available: 13.5,
      booked: 0,
      type: {
        id: "90000000000000012",
        name: "Vacation",
        paid: true,
        unit: "days",
      },
    },
    {
      available: 6,
      booked: 2,
      type: {
        id: "90000000000000013",
        name: "Doctor",
        paid: false,
        unit: "hours",
      },
    },
  ]);
});

await test("leave requests are the person's own unless asked otherwise, with ids exact and days read", async () => {
  const { run, sent } = standIn(
    zoho(
      '{"data":[{"from_date":"05-Mar-2026","to_date":"06-Mar-2026","date_of_request":"01-Mar-2026","leave_type":{"unit":"Days","name":"Vacation","id":900000000000000004,"type":"PAID"},"approval_status":"Approved","days":{"05-Mar-2026":{"leave_count":"1.0"},"06-Mar-2026":{"leave_count":"0.5","start_time":"09:00","end_time":"13:00"}},"leave_id":900000000000000006,"employee":{"zoho_id":900000000000000001,"name":"Ada Lovelace","id":"HRM02"}}],"message":"Record(s) fetched successfully.","status":"success"}'
    )
  );
  const result = await run(
    call(listLeave, {
      from: "2026-03-01",
      status: "approved",
      to: "2026-03-31",
    })
  );
  assert.ok(
    result._tag === "Success",
    String(result._tag === "Failure" && result.failure)
  );
  assert.deepEqual(sent[0]?.query, {
    approval_status: "APPROVED",
    data_select: "MINE",
    from_date: "01-Mar-2026",
    limit: "200",
    offset: "1",
    to_date: "31-Mar-2026",
  });
  assert.deepEqual(result.success, {
    leave: [
      {
        days: [
          { count: 1, date: "2026-03-05" },
          { count: 0.5, date: "2026-03-06", end: "13:00", start: "09:00" },
        ],
        employee: { id: "900000000000000001", name: "Ada Lovelace" },
        from: "2026-03-05",
        id: "900000000000000006",
        requested: "2026-03-01",
        status: "Approved",
        to: "2026-03-06",
        type: {
          id: "900000000000000004",
          name: "Vacation",
          paid: true,
          unit: "days",
        },
      },
    ],
    more: false,
  });
});

await test("applying for leave sends a form with the organisation's dates and half days", async () => {
  const { run, sent } = standIn(
    zoho({ data: { id: "900000000000000016" }, status: "success" })
  );
  const result = await run(
    call(createLeave, {
      days: [{ date: "2026-03-06", half: "first" }],
      from: "2026-03-05",
      reason: "Family",
      to: "2026-03-06",
      type_id: "900000000000000004",
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { id: "900000000000000016" });
  assert.equal(sent[0]?.path, "/api/v3/leave-tracker/leaves");
  assert.deepEqual(formOf(sent[0]), {
    days: '{"06-Mar-2026":{"leave_count":0.5,"session":1}}',
    employee_email_id: "ada@example.com",
    from_date: "05-Mar-2026",
    leave_type_id: "900000000000000004",
    reason: "Family",
    to_date: "06-Mar-2026",
    unit: "Days",
  });
});

await test("cancelling leave patches the one request", async () => {
  const { run, sent } = standIn(
    zoho({
      data: { id: 900_000_000_000_000_017n.toString() },
      status: "success",
    })
  );
  const result = await run(
    call(cancelLeave, { id: "900000000000000017", reason: "Plans changed" })
  );
  assert.ok(result._tag === "Success");
  assert.equal(sent[0]?.method, "PATCH");
  assert.equal(
    sent[0]?.path,
    "/api/v3/leave-tracker/leaves/900000000000000017"
  );
  assert.deepEqual(formOf(sent[0]), { reason: "Plans changed" });
});

await test("holidays come with each day's share", async () => {
  const { run } = standIn(
    zoho({
      data: [
        {
          days: { "14-Apr-2026": { holiday_count: 1, session: 0 } },
          description: "",
          from_date: "14-Apr-2026",
          holiday_id: "900000000000000014",
          holiday_name: "Easter Monday",
          is_restricted_holiday: 0,
          to_date: "14-Apr-2026",
        },
      ],
      status: "success",
    })
  );
  const result = await run(
    call(listHolidays, { from: "2026-04-01", to: "2026-04-30" })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.holidays, [
    {
      days: [{ count: 1, date: "2026-04-14" }],
      from: "2026-04-14",
      id: "900000000000000014",
      name: "Easter Monday",
      restricted: false,
      to: "2026-04-14",
    },
  ]);
});
