/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Leave and holidays, and finding an employee's record.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import {
  Clock,
  Day,
  Email,
  Failure,
  Id,
  account,
  employee,
  limit,
  offset,
  optional,
  leftOutField,
  reads,
  text,
} from "../shapes.ts";

export const LeaveType = Schema.Struct({
  id: Id,
  name: Schema.String,
  paid: Schema.Boolean,
  unit: Schema.Literals(["days", "hours"]),
});
export type LeaveType = typeof LeaveType.Type;

export const LeaveDay = Schema.Struct({
  count: Schema.Finite.annotate({
    description: "How much of the day: 1, 0.5, or hours.",
  }),
  date: Day,
  end: optional(Clock, "When it ends, for leave by the hour."),
  start: optional(Clock, "When it starts, for leave by the hour."),
});
export type LeaveDay = typeof LeaveDay.Type;

export const Leave = Schema.Struct({
  days: Schema.Array(LeaveDay),
  employee: Schema.Struct({
    id: Id,
    name: optional(Schema.String, "Their name."),
  }),
  from: Day,
  id: Id,
  requested: optional(Day, "When it was asked for."),
  status: optional(
    Schema.String,
    "Pending, Approved, Rejected, Cancelled or Cancel pending."
  ),
  to: Day,
  type: LeaveType,
});
export type Leave = typeof Leave.Type;

export const listLeave = defineFunction({
  title: "List leave requests",
  ...reads,
  description:
    "Leave requests in Zoho People that touch a range of days: the person's own unless whose says otherwise, with each day's share.",
  error: Failure,
  id: "zoho-people::leave::list",
  input: Schema.Struct({
    account,
    from: Day,
    limit,
    offset,
    status: optional(
      Schema.Literals(["pending", "approved", "rejected", "cancelled", "all"]),
      "Only requests in this state; all unless given."
    ),
    to: Day,
    type_id: optional(Id, "Only this leave type."),
    whose: optional(
      Schema.Literals(["mine", "reportees", "direct-reportees", "all"]),
      "Whose requests: the person's own unless given; reportees for a manager's team."
    ),
  }),
  output: Schema.Struct({
    left_out: leftOutField,
    leave: Schema.Array(Leave),
    more: Schema.Boolean,
  }),
});

export const Balance = Schema.Struct({
  available: Schema.Finite,
  booked: Schema.Finite.annotate({
    description: "Taken or booked so far this leave year.",
  }),
  type: LeaveType,
});
export type Balance = typeof Balance.Type;

export const leaveBalance = defineFunction({
  title: "Show leave left",
  ...reads,
  description:
    "How much of each leave type a person has left and has taken this leave year in Zoho People. Each type's id is what zoho-people::leave::create takes.",
  error: Failure,
  id: "zoho-people::leave::balance",
  input: Schema.Struct({
    account,
    employee,
    until: optional(
      Day,
      "Count up to this day; the end of the leave year unless given."
    ),
  }),
  output: Schema.Struct({
    left_out: leftOutField,
    balances: Schema.Array(Balance),
  }),
});

export const Holiday = Schema.Struct({
  days: Schema.Array(
    Schema.Struct({
      count: Schema.Finite.annotate({
        description: "1 for a whole day, 0.5 for half.",
      }),
      date: Day,
    })
  ),
  description: text("What the organisation wrote about it."),
  from: Day,
  id: Id,
  name: Schema.String,
  restricted: Schema.Boolean.annotate({
    description: "A restricted holiday, which a person chooses to take.",
  }),
  to: Day,
});
export type Holiday = typeof Holiday.Type;

export const listHolidays = defineFunction({
  title: "List public holidays",
  ...reads,
  description:
    "The organisation's holidays in Zoho People over a range of days.",
  error: Failure,
  id: "zoho-people::holidays::list",
  input: Schema.Struct({ account, from: Day, limit, offset, to: Day }),
  output: Schema.Struct({
    left_out: leftOutField,
    holidays: Schema.Array(Holiday),
    more: Schema.Boolean,
  }),
});

export const Employee = Schema.Struct({
  department: text("Their department."),
  designation: text("Their job title."),
  email: Email,
  employee_id: text("The organisation's own employee number."),
  first_name: text("First name."),
  id: Id.annotate({
    description: "Zoho People's record id for the employee (its erecno).",
  }),
  last_name: text("Last name."),
  location: text("Where they work."),
  reporting_to: text("Who they report to, as Zoho shows it."),
  status: text("Active, Resigned and the like."),
});
export type Employee = typeof Employee.Type;

export const getEmployee = defineFunction({
  title: "Show an employee",
  ...reads,
  description:
    "An employee's record in Zoho People: the person the account signed in as unless another is named by email.",
  error: Failure,
  id: "zoho-people::employees::get",
  input: Schema.Struct({ account, employee }),
  output: Employee,
});
