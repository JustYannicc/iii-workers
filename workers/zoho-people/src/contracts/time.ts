/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Time tracking: time logged against jobs, the jobs and projects to log against, and timesheets.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import {
  describeContract,
  describeId,
  NeedsPersonApproval,
} from "person-approval/contract";

import {
  Clock,
  Day,
  Email,
  Failure,
  Hours,
  Id,
  Named,
  OwnedFailure,
  account,
  employee,
  limit,
  offset,
  optional,
  reads,
  text,
  writes,
} from "../shapes.ts";

export const TimeLog = Schema.Struct({
  approval: text(
    "Zoho's approval state: notsubmitted, pending, approved, rejected."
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

export const listTimeLogs = defineFunction({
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
    more: Schema.Boolean.annotate({
      description:
        "Whether there are more: ask again with offset raised by what came back.",
    }),
    time_logs: Schema.Array(TimeLog),
  }),
});

const howLong = {
  from: optional(
    Clock,
    "When the work started, as HH:MM; give to with it, in place of hours."
  ),
  hours: optional(Hours, "How long, in place of from and to."),
  to: optional(Clock, "When the work ended, as HH:MM."),
};

const oneWay = Schema.makeFilter(
  (input: { hours?: number; from?: string; to?: string }) => {
    const range = input.from !== undefined || input.to !== undefined;
    if (input.hours !== undefined && range) {
      return "give hours, or from and to, not both";
    }
    if (range && (input.from === undefined || input.to === undefined)) {
      return "from and to go together";
    }
    return input.from === undefined ||
      input.to === undefined ||
      input.to > input.from
      ? true
      : "to must come after from";
  }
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
const CREATE_FOR = "zoho-people::time-logs::create-for";
const UPDATE_FOR = "zoho-people::time-logs::update-for";
const createElsewhere = employeeOnlyIn(CREATE_FOR);
const updateElsewhere = employeeOnlyIn(UPDATE_FOR);
const theirs = Email.annotate({
  description:
    "The other employee's work email. Changing their records needs the rights to in Zoho People.",
});

const logged = {
  account,
  billable: optional(
    Schema.Boolean,
    "Whether the time is billable; the job's default unless given."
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
  ...writes,
  description:
    "Logs the person's own time against a job in Zoho People's time tracker, as hours or as a range of the day. Zoho may refuse by its own rules: a future day, a weekend or holiday, more than the attendance hours.",
  error: Failure,
  id: "zoho-people::time-logs::create",
  input: Schema.Struct({ ...logged, employee: createElsewhere.field }).check(
    oneWay,
    someTime,
    createElsewhere.check
  ),
  output: Schema.Struct({ id: Id }),
});

export const createTimeLogFor = defineFunction({
  approvalDescribe: describeId({ id: CREATE_FOR }),
  description:
    "Logs another employee's time against a job in Zoho People, where the account may. It changes their record, so it runs only after the person approves exactly this call.",
  error: Schema.Union([Failure, NeedsPersonApproval]),
  id: CREATE_FOR,
  input: Schema.Struct({ ...logged, employee: theirs }).check(oneWay, someTime),
  onBehalf: "sends",
  output: Schema.Struct({ id: Id }),
});
export const describeCreateFor = describeContract(createTimeLogFor);

const relogged = {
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
  ...writes,
  description:
    "Changes a time log of the person's own: its day, job, hours or range, billing, work item or description. The worker first reads whose the time log is, and refuses anybody else's with NotTheirTime.",
  error: OwnedFailure,
  id: "zoho-people::time-logs::update",
  input: Schema.Struct({ ...relogged, employee: updateElsewhere.field }).check(
    oneWay,
    updateElsewhere.check
  ),
  output: Schema.Struct({ id: Id }),
});

export const updateTimeLogFor = defineFunction({
  approvalDescribe: describeId({ id: UPDATE_FOR }),
  description:
    "Changes another employee's time log in Zoho People, where the account may. It changes their record, so it runs only after the person approves exactly this call, and only on a time log that is that employee's.",
  error: Schema.Union([OwnedFailure, NeedsPersonApproval]),
  id: UPDATE_FOR,
  input: Schema.Struct({ ...relogged, employee: theirs }).check(oneWay),
  onBehalf: "sends",
  output: Schema.Struct({ id: Id }),
});
export const describeUpdateFor = describeContract(updateTimeLogFor);

// Each is read first, and Zoho locks that read for five minutes after 100 in a minute.
const MOST_DELETED = 50;

export const deleteTimeLogs = defineFunction({
  ...writes,
  description:
    "Deletes time logs of the person's own, for good. The worker first reads whose each one is, and deletes none when one is anybody else's (NotTheirTime).",
  error: OwnedFailure,
  id: "zoho-people::time-logs::delete",
  input: Schema.Struct({
    account,
    ids: Schema.NonEmptyArray(Id)
      .check(Schema.isMaxLength(MOST_DELETED))
      .annotate({
        description: `The time logs to delete, at most ${MOST_DELETED} at a time.`,
      }),
  }),
  output: Schema.Struct({ deleted: Schema.Int }),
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
  output: Schema.Struct({ jobs: Schema.Array(Job), more: Schema.Boolean }),
});

export const Project = Schema.Struct({
  client: optional(Named, "The client it is for."),
  id: Id,
  name: Schema.String,
  status: optional(Schema.String, "IN_PROGRESS or COMPLETED."),
});
export type Project = typeof Project.Type;

export const listProjects = defineFunction({
  ...reads,
  description: "The projects a person is on in Zoho People's time tracker.",
  error: Failure,
  id: "zoho-people::projects::list",
  input: Schema.Struct({ account, employee, limit, offset, search, status }),
  output: Schema.Struct({
    more: Schema.Boolean,
    projects: Schema.Array(Project),
  }),
});

export const listClients = defineFunction({
  ...reads,
  description: "The clients in Zoho People's time tracker.",
  error: Failure,
  id: "zoho-people::clients::list",
  input: Schema.Struct({ account, limit, offset, search }),
  output: Schema.Struct({ clients: Schema.Array(Named), more: Schema.Boolean }),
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
    more: Schema.Boolean,
    timesheets: Schema.Array(Timesheet),
  }),
});

export const createTimesheet = defineFunction({
  ...writes,
  description:
    "Puts the time logged over a range into a timesheet, and sends it for approval when submit is true.",
  error: Failure,
  id: "zoho-people::timesheets::create",
  input: Schema.Struct({
    account,
    description: text("A description."),
    employee,
    from: Day,
    job_id: optional(Id, "Only this job's time."),
    name: Schema.NonEmptyString.annotate({
      description: "The timesheet's name.",
    }),
    project_id: optional(Id, "Only this project's time."),
    submit: optional(
      Schema.Boolean,
      "Send it for approval at once; a draft unless true."
    ),
    to: Day,
  }),
  output: Schema.Struct({ ids: Schema.Array(Id) }),
});
