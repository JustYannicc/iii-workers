/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Attendance: what a day looks like, the punches behind it, and adding or correcting them.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import {
  Clock,
  Day,
  Failure,
  Hours,
  Id,
  LocalTime,
  account,
  employee,
  optional,
  reads,
  text,
  writes,
} from "../shapes.ts";
import { WebFailure } from "./pages.ts";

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
  ...reads,
  description:
    "Attendance day by day over a range, as Zoho People's attendance report shows it: status, first in, last out, hours, overtime and shortfall, and the shift.",
  error: Failure,
  id: "zoho-people::attendance::list",
  input: Schema.Struct({ account, employee, ...range }),
  output: Schema.Struct({ days: Schema.Array(ReportDay) }),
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
  ...reads,
  description:
    "The attendance entries over a range, each with the id that zoho-people::attendance-entries::update and ::delete take.",
  error: Failure,
  id: "zoho-people::attendance-entries::list",
  input: Schema.Struct({ account, employee, ...range }),
  output: Schema.Struct({ entries: Schema.Array(Entry) }),
});

const Changed = Schema.Struct({ ok: Schema.Literal(true) });

export const checkIn = defineFunction({
  ...writes,
  description:
    "Checks the person in now, as the Check-in button in Zoho People does. Where Zoho does not let the person's role check in through its API, it presses that button on the web app instead, through iii's browser worker, once the person has signed in there with zoho-people::pages::sign-in; the note is not sent that way.",
  error: WebFailure,
  id: "zoho-people::attendance::check-in",
  input: Schema.Struct({ account, note: text("A note on the check-in.") }),
  output: Changed,
});

export const checkOut = defineFunction({
  ...writes,
  description:
    "Checks the person out now, as the Check-out button in Zoho People does. Where Zoho does not let the person's role check out through its API, it presses that button on the web app instead, through iii's browser worker, once the person has signed in there with zoho-people::pages::sign-in; the note is not sent that way.",
  error: WebFailure,
  id: "zoho-people::attendance::check-out",
  input: Schema.Struct({ account, note: text("A note on the check-out.") }),
  output: Changed,
});

export const addAttendance = defineFunction({
  ...writes,
  description:
    "Adds a check-in, and its check-out when given, for any day, past days included. Zoho lets only attendance admins add entries this way; anyone else corrects a past day with zoho-people::attendance::regularize.",
  error: Failure,
  id: "zoho-people::attendance-entries::create",
  input: Schema.Struct({
    account,
    check_in: LocalTime,
    check_out: optional(LocalTime, "The check-out that goes with it."),
    employee,
    time_zone: optional(
      Schema.String,
      "The time zone the times are in, such as Europe/Paris. The employee's own in Zoho unless given."
    ),
  }).check(
    Schema.makeFilter(({ check_in, check_out }) =>
      check_out === undefined || check_out > check_in
        ? true
        : "check_out must come after check_in"
    )
  ),
  output: Schema.Struct({
    added: Schema.Int,
    skipped: Schema.Array(Schema.String).annotate({
      description: "What Zoho said about each entry it did not add.",
    }),
  }),
});

const EntryRef = {
  date: Day.annotate({ description: "The day the entry counts for." }),
  id: Id.annotate({
    description: "The entry's id, from zoho-people::attendance-entries::list.",
  }),
};

export const updateAttendance = defineFunction({
  ...writes,
  description:
    "Changes one attendance entry's check-in or check-out time, or its notes.",
  error: Failure,
  id: "zoho-people::attendance-entries::update",
  input: Schema.Struct({
    account,
    ...EntryRef,
    check_in: optional(LocalTime, "The new check-in."),
    check_in_note: text("A note on the check-in."),
    check_out: optional(LocalTime, "The new check-out."),
    check_out_note: text("A note on the check-out."),
  }),
  output: Changed,
});

export const deleteAttendance = defineFunction({
  ...writes,
  description: "Deletes one attendance entry.",
  error: Failure,
  id: "zoho-people::attendance-entries::delete",
  input: Schema.Struct({ account, ...EntryRef }),
  output: Changed,
});

export const regularize = defineFunction({
  ...writes,
  description:
    "Asks for a past day's attendance to be corrected to the times given, as Regularization in Zoho People does: the request goes to the person's approver, and the day changes once it is approved.",
  error: Failure,
  id: "zoho-people::attendance::regularize",
  input: Schema.Struct({
    account,
    check_in: Clock.annotate({
      description: "When the person actually checked in, as HH:MM.",
    }),
    check_out: Clock.annotate({
      description: "When the person actually checked out, as HH:MM.",
    }),
    date: Day,
    description: text("What happened, for the approver."),
    reason: text(
      "The reason, as the organisation names its reasons, such as Forgot to Check-Out."
    ),
  }).check(
    Schema.makeFilter(({ check_in, check_out }) =>
      check_out > check_in ? true : "check_out must come after check_in"
    )
  ),
  output: Changed,
});
