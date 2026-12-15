// Attendance against a stand-in for connect and Zoho People: what is asked, and what comes back.
import assert from "node:assert/strict";

import { refusedWith } from "connect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  addAttendance,
  getAttendance,
  listAttendance,
  listEntries,
  regularize,
  ServiceRefused,
  updateAttendance,
} from "../src/contracts.ts";
import { formOf, standIn, zoho } from "./stand-in.ts";

test("a day's attendance asks for the day in the organisation's format, and reads every punch", async () => {
  const { run, sent } = standIn(
    zoho({
      allowedToCheckIn: true,
      entries: [
        {
          checkIn: "2026-03-05 08:15:00",
          checkIn_Location: "Springfield",
          checkOut: "2026-03-05 12:00:00",
          sourceOfPunchIn: "Web",
          sourceOfPunchOut: "Web",
        },
        {
          checkIn: "2026-03-05 12:30:00",
          checkOut: "-",
          sourceOfPunchIn: "Mobile",
        },
      ],
      firstIn: "2026-03-05 08:15:00",
      lastOut: "-",
      paidBreak: "00:00",
      status: "Present",
      totalHrs: "03:45",
      unPaidBreak: "00:30",
    })
  );
  const result = await run(call(getAttendance, { date: "2026-03-05" }));
  assert.ok(
    result._tag === "Success",
    String(result._tag === "Failure" && result.failure)
  );
  assert.deepEqual(
    sent[0]?.path,
    "/people/api/attendance/getAttendanceEntries"
  );
  assert.deepEqual(sent[0]?.query, {
    date: "05-Mar-2026",
    dateFormat: "yyyy-MM-dd HH:mm:ss",
  });
  assert.equal(sent[0]?.answer, "base64");
  assert.deepEqual(result.success, {
    can_check_in: true,
    date: "2026-03-05",
    first_in: "2026-03-05T08:15:00",
    hours: 3.75,
    paid_break_hours: 0,
    punches: [
      {
        check_in: "2026-03-05T08:15:00",
        check_in_location: "Springfield",
        check_in_source: "Web",
        check_out: "2026-03-05T12:00:00",
        check_out_source: "Web",
      },
      { check_in: "2026-03-05T12:30:00", check_in_source: "Mobile" },
    ],
    status: "Present",
    unpaid_break_hours: 0.5,
  });
});

test("the report names the person the account signed in as, and gives each day in order", async () => {
  const { run, sent } = standIn(
    zoho({
      "2026-03-06": {
        FirstIn: "-",
        LastOut: "-",
        Status: "Weekend",
        TotalHours: "00:00",
      },
      "2026-03-05": {
        DeviationTime: "00:15",
        FirstIn: "05-Mar-2026 08:15 AM",
        LastOut: "05-Mar-2026 08:00 PM",
        OverTime: "00:00",
        ShiftEndTime: "06:00 PM",
        ShiftName: "General",
        ShiftStartTime: "09:00 AM",
        Status: "Present",
        TotalHours: "11:15",
        WorkingHours: "11:15",
      },
    })
  );
  const result = await run(
    call(listAttendance, { from: "2026-03-05", to: "2026-03-06" })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(sent[0]?.query, {
    dateFormat: "yyyy-MM-dd",
    edate: "2026-03-06",
    emailId: "ada@example.com",
    sdate: "2026-03-05",
  });
  assert.deepEqual(result.success.days, [
    {
      date: "2026-03-05",
      deviation_hours: 0.25,
      first_in: "2026-03-05T08:15",
      hours: 11.25,
      last_out: "2026-03-05T20:00",
      overtime_hours: 0,
      shift: { end: "06:00 PM", name: "General", start: "09:00 AM" },
      status: "Present",
      working_hours: 11.25,
    },
    { date: "2026-03-06", hours: 0, status: "Weekend" },
  ]);
});

test("entries keep their 18-digit ids exactly, and read the organisation's dates", async () => {
  const { run, sent } = standIn(
    zoho(
      '{"data":[{"punch_out":{"source":"Web","punch":"05/03/2026 19:00"},"punch_in":{"source":"Web","punch":"05/03/2026 18:00"},"is_break":false,"is_hourly_permission":false,"origin_day":"05/03/2026","entry_id":900000000000000015,"is_on_duty":false}],"message":"Request processed successfully.","status":"success"}'
    ),
    { dateFormat: "dd/MM/yyyy" }
  );
  const result = await run(
    call(listEntries, { from: "2026-03-01", to: "2026-03-07" })
  );
  assert.ok(
    result._tag === "Success",
    String(result._tag === "Failure" && result.failure)
  );
  assert.deepEqual(sent[0]?.query, {
    employee_email_id: "ada@example.com",
    from_date: "01/03/2026",
    to_date: "07/03/2026",
  });
  assert.deepEqual(result.success.entries, [
    {
      check_in: "2026-03-05T18:00",
      check_in_source: "Web",
      check_out: "2026-03-05T19:00",
      check_out_source: "Web",
      date: "2026-03-05",
      id: "900000000000000015",
      is_break: false,
      on_duty: false,
      permission: false,
    },
  ]);
});

test("adding a past day sends one punch pair as a form with its own date format", async () => {
  const { run, sent } = standIn(
    zoho({
      data: { skipped_empolyee_info: [], success_count: 1 },
      status: "success",
    })
  );
  const result = await run(
    call(addAttendance, {
      check_in: "2026-03-04T08:15",
      check_out: "2026-03-04T12:00",
      time_zone: "Europe/Paris",
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { added: 1, skipped: [] });
  assert.equal(sent[0]?.method, "POST");
  assert.equal(sent[0]?.path, "/api/v3/attendance/entries");
  assert.equal(sent[0]?.content_type, "application/x-www-form-urlencoded");
  assert.deepEqual(formOf(sent[0]), {
    datetime_format: "yyyy-MM-dd HH:mm:ss",
    entries_timezone: "Europe/Paris",
    punch_details:
      '[{"employee_mail_id":"ada@example.com","punch_in":"2026-03-04 08:15:00","punch_out":"2026-03-04 12:00:00"}]',
  });
});

test("a check-out before its check-in is refused before anything is sent", async () => {
  const { run, sent } = standIn(zoho({}));
  const result = await run(
    call(addAttendance, {
      check_in: "2026-03-04T12:00",
      check_out: "2026-03-04T08:00",
    })
  );
  assert.ok(result._tag === "Failure");
  assert.deepEqual(sent, []);
});

test("a regularization sends the day's times as minutes, keyed by the organisation's date", async () => {
  const { run, sent } = standIn(
    zoho({
      message: "Success",
      result: {},
      status: 0,
      uri: "/api/attendance/addRegularization",
    })
  );
  const result = await run(
    call(regularize, {
      check_in: "08:15",
      check_out: "17:30",
      date: "2026-03-04",
      reason: "Forgot to Check-Out",
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(sent[0]?.query, {
    data: '{"04-Mar-2026":{"ftime":495,"ttime":1050,"reasonanddesc":{"reason":"Forgot to Check-Out"}}}',
    endDate: "04-Mar-2026",
    startDate: "04-Mar-2026",
    type: "addData",
  });
});

test("a refusal Zoho writes inside a 200 reaches the caller as ServiceRefused with its code, never its words", async () => {
  const { run } = standIn(
    zoho({
      response: {
        errors: { code: 7038, message: "Permission denied to add" },
        message: "Error occurred",
        status: 1,
        uri: "/api/attendance",
      },
    })
  );
  const result = await run(
    call(updateAttendance, {
      check_in: "2026-03-04T08:00",
      date: "2026-03-04",
      id: "1",
    })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceRefused
  );
  assert.deepEqual(refusedWith(result.failure), { code: "7038", status: 200 });
  assert.ok(!result.failure.message.includes("Permission denied"));
});

test("an invalid token answers 401, which connect renews before the worker sees it", async () => {
  const { run } = standIn(
    zoho(
      {
        response: {
          errors: {
            code: 7213,
            message: "The provided OAuth token is invalid.",
          },
          status: 1,
        },
      },
      401
    )
  );
  const result = await run(call(getAttendance, { date: "2026-03-05" }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceRefused
  );
  assert.equal(result.failure.status, 401);
});

test("an account whose organisation writes dates its own way is asked in that format, the default account too", async () => {
  const { run, sent } = standIn(zoho({ entries: [], status: "Absent" }), {
    dateFormats: { work: "MM/dd/yyyy" },
  });
  const result = await run(call(getAttendance, { date: "2026-03-05" }));
  assert.ok(result._tag === "Success");
  assert.equal(sent[0]?.query?.date, "03/05/2026");
});
