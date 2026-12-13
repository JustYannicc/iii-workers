// Attendance handlers. A day's summary and the report come from Zoho's older API: the day is asked
// for in the organisation's format and answered in one of our choosing. Entries, by id, come from
// its newer one, which speaks the organisation's format both ways.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { given, string } from "./answers.ts";
import {
  addAttendance,
  checkIn,
  checkOut,
  deleteAttendance,
  getAttendance,
  listAttendance,
  listEntries,
  regularize,
  updateAttendance,
} from "./contracts/attendance.ts";
import type { Entry, ReportDay } from "./contracts/attendance.ts";
import { dayOf, formatDate, hoursOf, minutesOf, timeOf } from "./dates.ts";
import { pressCheck } from "./pages.ts";
import { ask, emailOf, formatFor } from "./people.ts";
import { service } from "./service.ts";
import { ServiceRefused } from "./shapes.ts";

// The format our requests ask Zoho's older API to answer in: dates and times both.
const STAMP = "yyyy-MM-dd HH:mm:ss";
const Text = Schema.optionalKey(Schema.Unknown);

const DaySummary = Schema.Struct({
  allowedToCheckIn: Text,
  entries: Schema.optionalKey(
    Schema.Array(Schema.Record(Schema.String, Schema.Unknown))
  ),
  firstIn: Text,
  lastOut: Text,
  paidBreak: Text,
  status: Text,
  totalHrs: Text,
  unPaidBreak: Text,
});

export const getAttendanceLive = implement(getAttendance, (input) =>
  Effect.gen(function* attendanceDay() {
    const log = yield* EvlogLogger;
    log.set({ "zoho-people": { date: input.date } });
    const format = yield* formatFor(input.account);
    const body = yield* ask({
      account: input.account,
      method: "GET",
      path: "/people/api/attendance/getAttendanceEntries",
      query: {
        date: formatDate(input.date, format),
        dateFormat: STAMP,
        emailId: input.employee,
      },
    }).pipe(service.as(DaySummary));
    const at = (value: unknown) => timeOf(value, format);
    return {
      date: input.date,
      punches: (body.entries ?? []).map((entry) =>
        given({
          check_in: at(entry.checkIn),
          check_in_location: string(entry.checkIn_Location),
          check_in_source: string(entry.sourceOfPunchIn),
          check_out: at(entry.checkOut),
          check_out_location: string(entry.checkOut_Location),
          check_out_source: string(entry.sourceOfPunchOut),
        })
      ),
      ...given({
        can_check_in:
          typeof body.allowedToCheckIn === "boolean"
            ? body.allowedToCheckIn
            : undefined,
        first_in: at(body.firstIn),
        hours: hoursOf(body.totalHrs),
        last_out: at(body.lastOut),
        paid_break_hours: hoursOf(body.paidBreak),
        status: string(body.status),
        unpaid_break_hours: hoursOf(body.unPaidBreak),
      }),
    };
  })
);

const ReportAnswer = Schema.Record(
  Schema.String,
  Schema.Record(Schema.String, Schema.Unknown)
);

export const listAttendanceLive = implement(listAttendance, (input) =>
  Effect.gen(function* attendanceReport() {
    const format = yield* formatFor(input.account);
    // The report needs an employee named, even for the person the account signed in as.
    const email = yield* emailOf(input.account, input.employee);
    const body = yield* ask({
      account: input.account,
      method: "GET",
      path: "/people/api/attendance/getUserReport",
      query: {
        dateFormat: "yyyy-MM-dd",
        edate: input.to,
        emailId: email,
        sdate: input.from,
      },
    }).pipe(service.as(ReportAnswer));
    const days: ReportDay[] = Object.entries(body)
      .flatMap(([date, day]) => {
        const iso = dayOf(date, format);
        if (iso === undefined) {
          return [];
        }
        const shift = string(day.ShiftName);
        return [
          {
            date: iso,
            ...given({
              deviation_hours: hoursOf(day.DeviationTime),
              first_in: timeOf(day.FirstIn, format),
              hours: hoursOf(day.TotalHours),
              last_out: timeOf(day.LastOut, format),
              overtime_hours: hoursOf(day.OverTime),
              shift:
                shift === undefined
                  ? undefined
                  : given({
                      end: string(day.ShiftEndTime),
                      name: shift,
                      start: string(day.ShiftStartTime),
                    }),
              status: string(day.Status),
              working_hours: hoursOf(day.WorkingHours),
            }),
          },
        ];
      })
      .toSorted((a, b) => a.date.localeCompare(b.date));
    return { days };
  })
);

const Punched = Schema.optionalKey(
  Schema.Struct({
    punch: Schema.optionalKey(Schema.String),
    source: Schema.optionalKey(Schema.String),
  })
);
const EntryAnswer = Schema.Struct({
  entry_id: Schema.String,
  is_break: Schema.optionalKey(Schema.Boolean),
  is_hourly_permission: Schema.optionalKey(Schema.Boolean),
  is_on_duty: Schema.optionalKey(Schema.Boolean),
  origin_day: Schema.String,
  punch_in: Punched,
  punch_out: Punched,
});
const EntriesAnswer = Schema.Struct({ data: Schema.Array(EntryAnswer) });

export const listEntriesLive = implement(listEntries, (input) =>
  Effect.gen(function* attendanceEntries() {
    const format = yield* formatFor(input.account);
    const email = yield* emailOf(input.account, input.employee);
    const body = yield* ask({
      account: input.account,
      method: "GET",
      path: "/api/v3/attendance/entries",
      query: {
        employee_email_id: email,
        from_date: formatDate(input.from, format),
        to_date: formatDate(input.to, format),
      },
    }).pipe(service.as(EntriesAnswer));
    const entries: Entry[] = body.data.flatMap((entry) => {
      const date = dayOf(entry.origin_day, format);
      return date === undefined
        ? []
        : [
            {
              date,
              id: entry.entry_id,
              is_break: entry.is_break ?? false,
              on_duty: entry.is_on_duty ?? false,
              permission: entry.is_hourly_permission ?? false,
              ...given({
                check_in: timeOf(entry.punch_in?.punch, format),
                check_in_source: entry.punch_in?.source,
                check_out: timeOf(entry.punch_out?.punch, format),
                check_out_source: entry.punch_out?.source,
              }),
            },
          ];
    });
    return { entries };
  })
);

// Zoho refuses some roles their own check-in through the API (Permission denied); the web app's
// button still works for them.
// Zoho's codes for "permission denied" (7037-7040 in its older API, 9000 in its time tracker).
const PERMISSION = /\bcode (?:703[7-9]|7040|9000)\b|permission denied/iu;
const refusedForRole = (failure: ServiceRefused) =>
  failure.status === 403 || PERMISSION.test(failure.reason);

const punch =
  (direction: "in" | "out") => (input: { account?: string; note?: string }) =>
    Effect.gen(function* check() {
      const log = yield* EvlogLogger;
      return yield* ask({
        account: input.account,
        form: { description: input.note },
        method: "POST",
        params: { direction },
        path: `/api/v3/attendance/entries/{direction}`,
      }).pipe(
        Effect.as({ ok: true as const }),
        Effect.catchIf(
          (failure) =>
            failure instanceof ServiceRefused && refusedForRole(failure),
          () =>
            Effect.gen(function* viaPage() {
              log.set({ "zoho-people": { route: "browser" } });
              return yield* pressCheck(input.account, direction);
            })
        )
      );
    });

export const checkInLive = implement(checkIn, punch("in"));
export const checkOutLive = implement(checkOut, punch("out"));

const AddAnswer = Schema.Struct({
  data: Schema.Struct({
    skipped_empolyee_info: Schema.optionalKey(Schema.Array(Schema.Unknown)),
    success_count: Schema.Int,
  }),
});

const stamp = (local: string) => formatDate(local, STAMP);

export const addAttendanceLive = implement(addAttendance, (input) =>
  Effect.gen(function* addEntry() {
    const email = yield* emailOf(input.account, input.employee);
    const body = yield* ask({
      account: input.account,
      form: {
        datetime_format: STAMP,
        entries_timezone: input.time_zone,
        punch_details: JSON.stringify([
          given({
            employee_mail_id: email,
            punch_in: stamp(input.check_in),
            punch_out:
              input.check_out === undefined
                ? undefined
                : stamp(input.check_out),
          }),
        ]),
      },
      method: "POST",
      path: "/api/v3/attendance/entries",
    }).pipe(service.as(AddAnswer));
    return {
      added: body.data.success_count,
      skipped: (body.data.skipped_empolyee_info ?? []).map((each) =>
        typeof each === "string" ? each : JSON.stringify(each)
      ),
    };
  })
);

// Zoho wants a changed entry's times in the organisation's date format, with the time after it.
const orgStamp = (local: string, format: string) =>
  formatDate(local, `${format} HH:mm:ss`);

export const updateAttendanceLive = implement(updateAttendance, (input) =>
  Effect.gen(function* updateEntry() {
    const format = yield* formatFor(input.account);
    return yield* ask({
      account: input.account,
      form: {
        date: formatDate(input.date, format),
        punch_in:
          input.check_in === undefined
            ? undefined
            : orgStamp(input.check_in, format),
        punch_in_note: input.check_in_note,
        punch_out:
          input.check_out === undefined
            ? undefined
            : orgStamp(input.check_out, format),
        punch_out_note: input.check_out_note,
      },
      method: "PUT",
      params: { id: input.id },
      path: `/api/v3/attendance/entries/{id}`,
    }).pipe(Effect.as({ ok: true as const }));
  })
);

export const deleteAttendanceLive = implement(deleteAttendance, (input) =>
  Effect.gen(function* deleteEntry() {
    const format = yield* formatFor(input.account);
    return yield* ask({
      account: input.account,
      method: "DELETE",
      params: { id: input.id },
      path: `/api/v3/attendance/entries/{id}`,
      query: { date: formatDate(input.date, format) },
    }).pipe(Effect.as({ ok: true as const }));
  })
);

export const regularizeLive = implement(regularize, (input) =>
  Effect.gen(function* regularizeDay() {
    const format = yield* formatFor(input.account);
    const day = formatDate(input.date, format);
    const reason =
      input.reason === undefined && input.description === undefined
        ? {}
        : {
            reasonanddesc: given({
              desc: input.description,
              reason: input.reason,
            }),
          };
    return yield* ask({
      account: input.account,
      method: "POST",
      path: "/people/api/attendance/addRegularization",
      query: {
        data: JSON.stringify({
          [day]: {
            ftime: minutesOf(input.check_in),
            ttime: minutesOf(input.check_out),
            ...reason,
          },
        }),
        endDate: day,
        startDate: day,
        type: "addData",
      },
    }).pipe(Effect.as({ ok: true as const }));
  })
);
