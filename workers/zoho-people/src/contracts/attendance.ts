/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Attendance: what a day looks like, the punches behind it, and adding or correcting them.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import {
  Day,
  Failure,
  Hours,
  Id,
  LocalTime,
  account,
  employee,
  optional,
  leftOutField,
  reads,
  text,
} from "../shapes.ts";

/** One check-in and its check-out, as the day's summary shows them. */
export const Punch = Schema.Struct({
  check_in: optional(LocalTime, "When the person checked in."),
  check_in_location: text("Where Zoho recorded the check-in."),
  check_in_source: text(
    "How it was recorded: Web, Mobile, Biometric, Regularization."
  ),
  check_out: optional(
    LocalTime,
    "When the person checked out; none while still in."
  ),
  check_out_location: text("Where Zoho recorded the check-out."),
  check_out_source: text("How it was recorded."),
});
export type Punch = typeof Punch.Type;

export const AttendanceDay = Schema.Struct({
  can_check_in: optional(
    Schema.Boolean,
    "Whether Zoho lets the person check in now."
  ),
  date: Day,
  first_in: optional(LocalTime, "The day's first check-in."),
  hours: optional(Hours, "The hours Zoho counts for the day."),
  last_out: optional(LocalTime, "The day's last check-out."),
  paid_break_hours: optional(Hours, "Paid breaks."),
  punches: Schema.Array(Punch),
  status: text(
    "Zoho's word for the day: Present, Absent, Weekend, Holiday, a leave type."
  ),
  unpaid_break_hours: optional(Hours, "Unpaid breaks."),
});
export type AttendanceDay = typeof AttendanceDay.Type;

export const getAttendance = defineFunction({
  title: "Show a day's attendance",
  ...reads,
  description:
    "One day's attendance in Zoho People: status, first check-in, last check-out, the hours counted and every check-in and check-out. An open check-in has no check_out yet.",
  error: Failure,
  id: "zoho-people::attendance::get",
  input: Schema.Struct({ account, date: Day, employee }),
  output: AttendanceDay,
});

export const ReportDay = Schema.Struct({
  date: Day,
  deviation_hours: optional(Hours, "How far the day fell short of the shift."),
  first_in: optional(LocalTime, "The day's first check-in."),
  hours: optional(Hours, "The hours present."),
  last_out: optional(LocalTime, "The day's last check-out."),
  overtime_hours: optional(Hours, "Hours beyond the shift."),
  shift: optional(
    Schema.Struct({
      end: text("When the shift ends, as Zoho writes it."),
      name: Schema.String,
      start: text("When the shift starts, as Zoho writes it."),
    }),
    "The shift the person was on."
  ),
  status: text("Zoho's word for the day."),
  working_hours: optional(Hours, "The hours Zoho counts as worked."),
});
export type ReportDay = typeof ReportDay.Type;

const range = {
  from: Day.annotate({ description: "The first day, as YYYY-MM-DD." }),
  to: Day.annotate({ description: "The last day, included, as YYYY-MM-DD." }),
};

export const listAttendance = defineFunction({
  title: "Show attendance over several days",
  ...reads,
  description:
    "Attendance day by day over a range, as Zoho People's attendance report shows it: status, first in, last out, hours, overtime and shortfall, and the shift.",
  error: Failure,
  id: "zoho-people::attendance::list",
  input: Schema.Struct({ account, employee, ...range }),
  output: Schema.Struct({
    left_out: leftOutField,
    days: Schema.Array(ReportDay),
  }),
});

export const Entry = Schema.Struct({
  check_in: optional(LocalTime, "The check-in."),
  check_in_source: text("How the check-in was recorded."),
  check_out: optional(LocalTime, "The check-out."),
  check_out_source: text("How the check-out was recorded."),
  date: Day.annotate({ description: "The day the entry counts for." }),
  id: Id,
  is_break: Schema.Boolean,
  on_duty: Schema.Boolean.annotate({
    description: "Recorded as time on duty away.",
  }),
  permission: Schema.Boolean.annotate({
    description: "Recorded as an hourly permission.",
  }),
});
export type Entry = typeof Entry.Type;

export const listEntries = defineFunction({
  title: "List check-ins and check-outs",
  ...reads,
  description:
    "The attendance entries over a range, each with the id that zoho-people::attendance-entries::update and ::delete take.",
  error: Failure,
  id: "zoho-people::attendance-entries::list",
  input: Schema.Struct({ account, employee, ...range }),
  output: Schema.Struct({
    left_out: leftOutField,
    entries: Schema.Array(Entry),
  }),
});
