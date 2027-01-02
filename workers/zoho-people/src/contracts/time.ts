/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Time tracking: time logged against jobs, the jobs and projects to log against, and timesheets.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import {
  Clock,
  Day,
  Email,
  Failure,
  Hours,
  Id,
  Named,
  account,
  employee,
  limit,
  offset,
  optional,
  leftOutField,
  reads,
  text,
} from "../shapes.ts";
import { closed } from "./asking.ts";
import {
  AlreadySubmitted,
  CREATE_FOR,
  OwnOpenFailure,
  UPDATE_FOR,
} from "./submitted.ts";

export const TimeLog = Schema.Struct({
  approval: text(
    "Zoho's approval state: notsubmitted, draft, pending, approved or rejected."
  ),
  billable: Schema.Boolean,
  client: optional(Named, "The client the job is for."),
  date: Day,
  description: text("What was done."),
  employee: text("Whose time it is, by email."),
  from: optional(
    Clock,
    "When the logged time started, for time logged as a range."
  ),
  hours: Hours,
  id: Id,
  job: Named,
  project: optional(Named, "The project the job belongs to."),
  running: Schema.Boolean.annotate({
    description: "A timer is running on it now.",
  }),
  to: optional(Clock, "When it ended."),
  work_item: text("The work item, a short label within the job."),
});
export type TimeLog = typeof TimeLog.Type;

export const ListedTimeLog = Schema.Struct({
  ...TimeLog.fields,
  hours: Schema.NullOr(Hours).annotate({
    description: "Decimal hours, or null when neither duration could be read.",
  }),
});

export const listTimeLogs = defineFunction({
  title: "List logged time",
  ...reads,
  description:
    "Time logged in Zoho People's time tracker over at most 31 days, with the job, project and client each log is for, optionally only one job's, project's or client's.",
  error: Failure,
  id: "zoho-people::time-logs::list",
  input: Schema.Struct({
    account,
    approval: optional(
      Schema.Literals(["approved", "unapproved", "all"]),
      "Only approved or unapproved logs; all unless given."
    ),
    billable: optional(
      Schema.Boolean,
      "Only billable, or only non-billable, logs."
    ),
    client_id: optional(Id, "Only logs for this client."),
    employee,
    from: Day.annotate({ description: "The first day, as YYYY-MM-DD." }),
    job_id: optional(Id, "Only logs on this job."),
    limit,
    offset,
    project_id: optional(Id, "Only logs on this project's jobs."),
    to: Day.annotate({
      description:
        "The last day, included, as YYYY-MM-DD. At most 31 days in all, from included: Zoho gives a month at a time.",
    }),
  }).check(
    Schema.makeFilter(({ from, to }) => {
      const days = (Date.parse(to) - Date.parse(from)) / 86_400_000;
      if (days < 0) {
        return "to must not come before from";
      }
      return days <= 30
        ? true
        : "Zoho gives at most a month of time logs at once: split the range";
    })
  ),
  output: Schema.Struct({
    left_out: leftOutField,
    more: Schema.Boolean.annotate({
      description:
        "Whether there are more: ask again with offset raised by the number of time logs plus left_out.",
    }),
    time_logs: Schema.Array(ListedTimeLog),
  }),
});

const howLong = {
  from: optional(
    Clock,
    "When the work started, as HH:MM; give to with it, in place of hours."
  ),
  hours: optional(
    Hours,
    "How long, in place of from and to, to the nearest minute: 1.33 is an hour and 20 minutes."
  ),
  to: optional(Clock, "When the work ended, as HH:MM."),
};

/** What is wrong with how a call says how long, or undefined. */
export const oneWay = (input: {
  readonly from?: string;
  readonly hours?: number;
  readonly to?: string;
}) => {
  const range = input.from !== undefined || input.to !== undefined;
  if (input.hours !== undefined && (input.hours < 0 || input.hours > 24)) {
    return "hours are from 0 to 24";
  }
  if (input.hours !== undefined && range) {
    return "give hours, or from and to, not both";
  }
  if (range && (input.from === undefined || input.to === undefined)) {
    return "from and to go together";
  }
  return input.from === undefined ||
    input.to === undefined ||
    input.to > input.from
    ? undefined
    : "to must come after from";
};
const isOneWay = Schema.makeFilter(
  (input: Parameters<typeof oneWay>[0]) => oneWay(input) ?? true
);

/**
 * Somebody else's time is logged and changed by functions of their own, which the person approves.
 * The field stays, to be refused: one a contract does not know is dropped, and the time would be
 * logged as the person's own.
 */
const employeeOnlyIn = (id: string) => ({
  check: Schema.makeFilter(
    (input: { readonly employee?: string }) =>
      input.employee === undefined ||
      `this logs only the person's own time: leave employee out, or use ${id}, which needs their approval`
  ),
  field: optional(
    Email,
    `Not taken here: another employee's time goes through ${id}, which needs the person's approval.`
  ),
});
const createElsewhere = employeeOnlyIn(CREATE_FOR);
const updateElsewhere = employeeOnlyIn(UPDATE_FOR);
export const logged = {
  account,
  billable: optional(
    Schema.Boolean,
    "Whether the time is billable; as the organisation's time tracker settings say unless given."
  ),
  date: Day,
  description: text("What was done."),
  job_id: Id.annotate({
    description: "The job, from zoho-people::jobs::list.",
  }),
  ...howLong,
  work_item: text("A work item within the job."),
};
const someTime = Schema.makeFilter(
  (input: { readonly hours?: number; readonly from?: string }) =>
    input.hours !== undefined ||
    input.from !== undefined ||
    "give hours, or from and to"
);

export const createTimeLog = defineFunction({
  title: "Log time",
  description:
    "Logs the person's own time against a job in Zoho People's time tracker, as hours or as a range of the day. Zoho may refuse by its own rules: a future day, a weekend or holiday, more than the attendance hours. The worker refuses a day in a timesheet that is waiting for approval or approved (AlreadySubmitted).",
  error: Schema.Union([Failure, AlreadySubmitted]),
  id: "zoho-people::time-logs::create",
  input: closed(
    Schema.Struct({ ...logged, employee: createElsewhere.field }).check(
      isOneWay,
      someTime,
      createElsewhere.check
    )
  ),
  onBehalf: "nobody_else",
  output: Schema.Struct({ id: Id }),
});

export const relogged = {
  account,
  billable: optional(Schema.Boolean, "Whether the time is billable."),
  date: optional(Day, "The new day."),
  description: text("The new description."),
  id: Id.annotate({
    description: "The time log, from zoho-people::time-logs::list.",
  }),
  job_id: optional(Id, "The new job."),
  ...howLong,
  work_item: text("The new work item."),
};

export const updateTimeLog = defineFunction({
  title: "Change logged time",
  description:
    "Changes a time log of the person's own: its day, job, hours or range, billing, work item or description. Each of these stays as it was where the call leaves it out: Zoho is asked to change the day and the job only where the call names them, and the worker sends the others again. Hours take the place of a range, whose from and to go. A location or comments on it may be lost: Zoho gives neither back and does not say whether they stay. What they were comes back in before, to set them back. The worker first reads the time log, and refuses anybody else's with NotTheirTime, and one that is waiting for approval or approved with AlreadySubmitted: zoho-people::time-logs::update-for changes that once the person approves it. It moves none onto a day in such a timesheet, and leaves the day and length of one a timer made alone.",
  error: OwnOpenFailure,
  id: "zoho-people::time-logs::update",
  input: closed(
    Schema.Struct({ ...relogged, employee: updateElsewhere.field }).check(
      isOneWay,
      updateElsewhere.check
    )
  ),
  onBehalf: "nobody_else",
  output: Schema.Struct({
    before: TimeLog.annotate({
      description: "The time log as it was before the change.",
    }),
    id: Id,
  }),
});

export const Job = Schema.Struct({
  billable: Schema.Boolean,
  client: optional(Named, "The client it is for."),
  end: optional(Day, "When the job ends."),
  estimated_hours: optional(Hours, "The hours planned."),
  id: Id,
  logged_hours: optional(Hours, "The hours logged so far, everyone's."),
  name: Schema.String,
  project: optional(Named, "The project it belongs to."),
  start: optional(Day, "When the job starts."),
  status: optional(Schema.String, "IN_PROGRESS or COMPLETED."),
});
export type Job = typeof Job.Type;

const status = optional(
  Schema.Literals(["in-progress", "completed", "all"]),
  "Only jobs in progress, or completed ones; all unless given."
);
const search = optional(Schema.String, "Only those whose name contains this.");

export const listJobs = defineFunction({
  title: "List jobs",
  ...reads,
  description:
    "The jobs a person can log time against in Zoho People, with their project and client: the person the account signed in as unless another employee is named.",
  error: Failure,
  id: "zoho-people::jobs::list",
  input: Schema.Struct({
    account,
    employee,
    limit,
    offset,
    project_id: optional(Id, "Only this project's jobs."),
    search,
    status,
  }),
  output: Schema.Struct({
    left_out: leftOutField,
    jobs: Schema.Array(Job),
    more: Schema.Boolean,
  }),
});

export const Project = Schema.Struct({
  client: optional(Named, "The client it is for."),
  id: Id,
  name: Schema.String,
  status: optional(Schema.String, "IN_PROGRESS or COMPLETED."),
});
export type Project = typeof Project.Type;

export const listProjects = defineFunction({
  title: "List projects",
  ...reads,
  description: "The projects a person is on in Zoho People's time tracker.",
  error: Failure,
  id: "zoho-people::projects::list",
  input: Schema.Struct({ account, employee, limit, offset, search, status }),
  output: Schema.Struct({
    left_out: leftOutField,
    more: Schema.Boolean,
    projects: Schema.Array(Project),
  }),
});

export const listClients = defineFunction({
  title: "List clients",
  ...reads,
  description: "The clients in Zoho People's time tracker.",
  error: Failure,
  id: "zoho-people::clients::list",
  input: Schema.Struct({ account, limit, offset, search }),
  output: Schema.Struct({
    left_out: leftOutField,
    clients: Schema.Array(Named),
    more: Schema.Boolean,
  }),
});

export const Timesheet = Schema.Struct({
  billable_hours: optional(Hours, "Billable hours."),
  description: text("The timesheet's description."),
  from: optional(Day, "Its first day."),
  hours: optional(Hours, "Every hour on it."),
  id: Id,
  name: Schema.String,
  non_billable_hours: optional(Hours, "Non-billable hours."),
  status: optional(Schema.String, "Draft, Pending, Approved or Rejected."),
  to: optional(Day, "Its last day."),
});
export type Timesheet = typeof Timesheet.Type;

export const listTimesheets = defineFunction({
  title: "List timesheets",
  ...reads,
  description:
    "Timesheets in Zoho People: the logged time put together for approval.",
  error: Failure,
  id: "zoho-people::timesheets::list",
  input: Schema.Struct({
    account,
    employee,
    from: optional(Day, "Only timesheets from this day on."),
    limit,
    offset,
    status: optional(
      Schema.Literals(["draft", "pending", "approved", "rejected", "all"]),
      "Only timesheets in this state; all unless given."
    ),
    to: optional(Day, "Only timesheets up to this day."),
  }),
  output: Schema.Struct({
    left_out: leftOutField,
    more: Schema.Boolean,
    timesheets: Schema.Array(Timesheet),
  }),
});
