/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Requests a person raises for their approver beside leave: working from home, on duty away from
// the office, an hourly permission, compensatory off for a day worked, and a leave grant. Each is
// listed here; raising and cancelling them is in request-changes.ts, deciding them approvals::decide.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import {
  Clock,
  Day,
  Failure,
  Hours,
  Id,
  Named,
  account,
  limit,
  offset,
  optional,
  leftOutField,
  reads,
  text,
} from "../shapes.ts";

const range = {
  from: Day.annotate({ description: "The first day, as YYYY-MM-DD." }),
  to: Day.annotate({ description: "The last day, included, as YYYY-MM-DD." }),
};
const inOrder = Schema.makeFilter(
  ({ from, to }: { from: string; to: string }) =>
    to >= from ? true : "to must not come before from"
);
const approval = text(
  "Zoho's word for where the request stands, such as Approved or Waiting for approval."
);
// Working from home ---------------------------------------------------------------------------

export const RemoteWork = Schema.Struct({
  approval,
  approval_code: optional(
    Schema.Int,
    "Zoho's status number for it, where Zoho gives no word."
  ),
  description: text("What the person wrote."),
  employee: optional(Named, "Whose request it is."),
  from: Day,
  id: Id,
  to: Day,
});
export type RemoteWork = typeof RemoteWork.Type;

export const listRemoteWork = defineFunction({
  title: "List days worked from home",
  ...reads,
  description:
    "Work-from-home requests over at most 31 days: the person's own, or their team's when team is true.",
  error: Failure,
  id: "zoho-people::remote-work::list",
  input: Schema.Struct({
    account,
    ...range,
    team: optional(
      Schema.Boolean,
      "The person's team's requests, for a manager."
    ),
  }).check(inOrder),
  output: Schema.Struct({
    left_out: leftOutField,
    requests: Schema.Array(RemoteWork),
  }),
});

// On duty ---------------------------------------------------------------------------------------

export const listOnDutyTypes = defineFunction({
  title: "List kinds of work away from the office",
  ...reads,
  description:
    "The organisation's on-duty types (a client visit, say) and how they may be taken: whole days, half or quarter days, hours.",
  error: Failure,
  id: "zoho-people::duty-requests::types",
  input: Schema.Struct({ account }),
  output: Schema.Struct({
    left_out: leftOutField,
    half_days: Schema.Boolean,
    hours: Schema.Boolean,
    quarter_days: Schema.Boolean,
    types: Schema.Array(Named),
    whole_days: Schema.Boolean,
  }),
});

export const OnDuty = Schema.Struct({
  approval,
  days: optional(Schema.Finite, "Days taken."),
  form_id: Id,
  from: Day,
  hours: optional(Hours, "Hours taken, for on duty by the hour."),
  id: Id,
  to: Day,
  type: text("The on-duty type's name."),
});
export type OnDuty = typeof OnDuty.Type;

export const listOnDuty = defineFunction({
  title: "List requests for work away",
  ...reads,
  description:
    "The person's on-duty requests over a range: time working away from the office.",
  error: Failure,
  id: "zoho-people::duty-requests::list",
  input: Schema.Struct({ account, ...range, offset }).check(inOrder),
  output: Schema.Struct({
    left_out: leftOutField,
    requests: Schema.Array(OnDuty),
  }),
});

// Hourly permission -----------------------------------------------------------------------------

export const listPermissionTypes = defineFunction({
  title: "List kinds of short absences",
  ...reads,
  description:
    "The hourly permissions (a short absence of a few hours) the person may apply for, with how much each allows.",
  error: Failure,
  id: "zoho-people::permissions::types",
  input: Schema.Struct({ account }),
  output: Schema.Struct({
    left_out: leftOutField,
    types: Schema.Array(
      Schema.Struct({
        allowed_hours: optional(Hours, "How many hours it allows."),
        applicable: Schema.Boolean,
        id: Id,
        most_times: optional(Schema.Int, "How many times it may be taken."),
        name: Schema.String,
      })
    ),
  }),
});

export const Permission = Schema.Struct({
  approval,
  date: Day,
  form_id: Id,
  from: optional(Clock, "When it starts."),
  id: Id,
  to: optional(Clock, "When it ends."),
  type_id: optional(Id, "The permission type."),
});
export type Permission = typeof Permission.Type;

export const listPermissions = defineFunction({
  title: "List short absences",
  ...reads,
  description: "The person's hourly-permission requests over a range.",
  error: Failure,
  id: "zoho-people::permissions::list",
  input: Schema.Struct({ account, ...range, offset }).check(inOrder),
  output: Schema.Struct({
    left_out: leftOutField,
    requests: Schema.Array(Permission),
  }),
});

// Compensatory off ------------------------------------------------------------------------------

export const CompOff = Schema.Struct({
  approval,
  balance: optional(
    Schema.String,
    "What is left to take, in days or as HH:MM."
  ),
  expires: optional(Day, "When it runs out."),
  id: Id,
  reason: text("What the person wrote."),
  state: text("BOOKABLE, AVAILED or EXPIRED."),
  unit: text("FULL_DAY, HALF_DAY, QUARTER_DAY or HOURS."),
  worked: Day.annotate({ description: "The day worked that earns it." }),
});
export type CompOff = typeof CompOff.Type;

const statusFilter = optional(
  Schema.Literals(["pending", "approved", "rejected", "cancelled", "all"]),
  "Only requests in this state; all unless given."
);

export const listCompOff = defineFunction({
  title: "List time off for days worked",
  ...reads,
  description:
    "The person's compensatory-off requests: time off earned by working a day off, and how much of each is left.",
  error: Failure,
  id: "zoho-people::comp-off::list",
  input: Schema.Struct({
    account,
    from: optional(Day, "Only days worked from this one."),
    limit,
    offset,
    status: statusFilter,
    to: optional(Day, "Only days worked up to this one."),
  }),
  output: Schema.Struct({
    left_out: leftOutField,
    more: Schema.Boolean,
    requests: Schema.Array(CompOff),
  }),
});

// Leave grants ----------------------------------------------------------------------------------

export const Grant = Schema.Struct({
  approval,
  count: Schema.Finite.annotate({ description: "Days or hours granted." }),
  effective: optional(Day, "From when it counts."),
  id: Id,
  reason: text("What was written."),
  type: Named,
});
export type Grant = typeof Grant.Type;

export const listGrants = defineFunction({
  title: "List extra leave",
  ...reads,
  description:
    "The person's leave-grant requests: extra leave of a grant type, asked for or given.",
  error: Failure,
  id: "zoho-people::leave-grants::list",
  input: Schema.Struct({
    account,
    from: optional(Day, "Only grants effective from this day."),
    limit,
    offset,
    status: statusFilter,
    to: optional(Day, "Only grants effective up to this day."),
  }),
  output: Schema.Struct({
    left_out: leftOutField,
    grants: Schema.Array(Grant),
    more: Schema.Boolean,
  }),
});
