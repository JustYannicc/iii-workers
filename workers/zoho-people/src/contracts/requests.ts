/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Requests a person raises for their approver beside leave: working from home, on duty away from
// the office, an hourly permission, compensatory off for a day worked, and a leave grant. Each is
// listed, raised and cancelled; deciding them is approvals::decide.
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
  reads,
  text,
  writes,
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
const Ok = Schema.Struct({ ok: Schema.Literal(true) });
const ById = Schema.Struct({
  account,
  id: Id.annotate({ description: "The request's id, from its list." }),
});
/** Requests whose cancelling Zoho wants the form they were raised on named too. */
const ByForm = Schema.Struct({
  account,
  form_id: Id.annotate({
    description: "The request's form_id, from its list.",
  }),
  id: Id.annotate({ description: "The request's id, from its list." }),
});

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
  output: Schema.Struct({ requests: Schema.Array(RemoteWork) }),
});

export const createRemoteWork = defineFunction({
  ...writes,
  description:
    "Asks to work from home over a range of at most 31 days, as Remote Work Requests in Zoho People does; it goes to the person's approver.",
  error: Failure,
  id: "zoho-people::remote-work::create",
  input: Schema.Struct({
    account,
    ...range,
    description: optional(
      Schema.String.check(Schema.isMaxLength(1000)),
      "Why, for the approver; some organisations require it."
    ),
    reason: optional(
      Schema.String.check(Schema.isMaxLength(200)),
      "One of the organisation's own work-from-home reasons; some require it."
    ),
  }).check(inOrder),
  output: Ok,
});

export const cancelRemoteWork = defineFunction({
  ...writes,
  description: "Cancels a work-from-home request.",
  error: Failure,
  id: "zoho-people::remote-work::cancel",
  input: Schema.Struct({
    ...ById.fields,
    reason: optional(
      Schema.String.check(Schema.isMaxLength(500)),
      "Why; some organisations require it."
    ),
  }),
  output: Ok,
});

// On duty ---------------------------------------------------------------------------------------

export const listOnDutyTypes = defineFunction({
  ...reads,
  description:
    "The organisation's on-duty types (a client visit, say) and how they may be taken: whole days, half or quarter days, hours.",
  error: Failure,
  id: "zoho-people::on-duty::types",
  input: Schema.Struct({ account }),
  output: Schema.Struct({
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
  ...reads,
  description:
    "The person's on-duty requests over a range: time working away from the office.",
  error: Failure,
  id: "zoho-people::on-duty::list",
  input: Schema.Struct({ account, ...range, offset }).check(inOrder),
  output: Schema.Struct({ requests: Schema.Array(OnDuty) }),
});

export const createOnDuty = defineFunction({
  ...writes,
  description:
    "Asks to be on duty away from the office over a range, as whole, half or quarter days, or between two times each day; it goes to the person's approver.",
  error: Failure,
  id: "zoho-people::on-duty::create",
  input: Schema.Struct({
    account,
    ...range,
    end: optional(
      Clock,
      "When it ends each day, with start, for on duty by the hour."
    ),
    half: optional(
      Schema.Literals(["first", "second"]),
      "Which half, for half days."
    ),
    part: optional(
      Schema.Literals(["whole", "half", "quarter"]),
      "How much of each day; whole unless given. Not with start and end."
    ),
    start: optional(
      Clock,
      "When it starts each day, with end, for on duty by the hour."
    ),
    type_id: Id.annotate({
      description: "The on-duty type, from zoho-people::on-duty::types.",
    }),
  })
    .check(inOrder)
    .check(
      Schema.makeFilter((input) => {
        const byHour = input.start !== undefined || input.end !== undefined;
        if (byHour && (input.start === undefined || input.end === undefined)) {
          return "start and end go together";
        }
        if (byHour && input.part !== undefined) {
          return "give part, or start and end, not both";
        }
        return !byHour || (input.end ?? "") > (input.start ?? "")
          ? true
          : "end must come after start";
      })
    ),
  output: Ok,
});

export const cancelOnDuty = defineFunction({
  ...writes,
  description: "Cancels an on-duty request.",
  error: Failure,
  id: "zoho-people::on-duty::cancel",
  input: ByForm,
  output: Ok,
});

// Hourly permission -----------------------------------------------------------------------------

export const listPermissionTypes = defineFunction({
  ...reads,
  description:
    "The hourly permissions (a short absence of a few hours) the person may apply for, with how much each allows.",
  error: Failure,
  id: "zoho-people::permissions::types",
  input: Schema.Struct({ account }),
  output: Schema.Struct({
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
  ...reads,
  description: "The person's hourly-permission requests over a range.",
  error: Failure,
  id: "zoho-people::permissions::list",
  input: Schema.Struct({ account, ...range, offset }).check(inOrder),
  output: Schema.Struct({ requests: Schema.Array(Permission) }),
});

export const createPermission = defineFunction({
  ...writes,
  description:
    "Applies for an hourly permission, a short absence within a day; it goes to the person's approver.",
  error: Failure,
  id: "zoho-people::permissions::create",
  input: Schema.Struct({
    account,
    date: Day,
    from: Clock,
    reason: text("Why, for the approver."),
    to: Clock,
    type_id: Id.annotate({
      description: "The permission type, from zoho-people::permissions::types.",
    }),
  }).check(
    Schema.makeFilter(({ from, to }) =>
      to > from ? true : "to must come after from"
    )
  ),
  output: Ok,
});

export const cancelPermission = defineFunction({
  ...writes,
  description: "Cancels an hourly-permission request.",
  error: Failure,
  id: "zoho-people::permissions::cancel",
  input: ByForm,
  output: Ok,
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
    more: Schema.Boolean,
    requests: Schema.Array(CompOff),
  }),
});

export const createCompOff = defineFunction({
  ...writes,
  description:
    "Asks for compensatory off for a day worked that was not a working day; it goes to the person's approver.",
  error: Failure,
  id: "zoho-people::comp-off::create",
  input: Schema.Struct({
    account,
    expires: optional(
      Day,
      "When the time off should run out, where the organisation lets the person say."
    ),
    hours: optional(
      Hours,
      "How long was worked, for compensatory off in hours. Not with part."
    ),
    part: optional(
      Schema.Literals(["whole", "half", "quarter"]),
      "How much of a day was worked, for compensatory off in days; whole unless hours is given."
    ),
    reason: text("Why, for the approver."),
    worked: Day.annotate({ description: "The day worked, as YYYY-MM-DD." }),
    worked_from: optional(Clock, "When work started that day."),
    worked_to: optional(Clock, "When work ended that day."),
  }).check(
    Schema.makeFilter((input) =>
      input.hours !== undefined && input.part !== undefined
        ? "give part or hours, not both"
        : true
    )
  ),
  output: Schema.Struct({ id: Id }),
});

export const cancelCompOff = defineFunction({
  ...writes,
  description: "Cancels a compensatory-off request.",
  error: Failure,
  id: "zoho-people::comp-off::cancel",
  input: ById,
  output: Ok,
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
  output: Schema.Struct({ grants: Schema.Array(Grant), more: Schema.Boolean }),
});

export const createGrant = defineFunction({
  ...writes,
  description:
    "Asks for a leave grant: extra days or hours of a grant leave type.",
  error: Failure,
  id: "zoho-people::leave-grants::create",
  input: Schema.Struct({
    account,
    count: Schema.Finite.check(Schema.isGreaterThan(0)).annotate({
      description: "Days or hours asked for.",
    }),
    effective: Day.annotate({
      description: "From when it should count, as YYYY-MM-DD.",
    }),
    reason: text("Why, for the approver."),
    type_id: Id.annotate({ description: "The grant leave type." }),
  }),
  output: Schema.Struct({ id: Id }),
});

export const cancelGrant = defineFunction({
  ...writes,
  description: "Cancels a leave-grant request.",
  error: Failure,
  id: "zoho-people::leave-grants::cancel",
  input: ById,
  output: Ok,
});
