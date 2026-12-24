/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Timers in Zoho People's time tracker, and a manager's decision on a timesheet. Zoho lets a
// timer run only for the person who started it, and its "stop" pauses: the time log stays.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import {
  Day,
  Failure,
  Hours,
  Id,
  Named,
  OwnedFailure,
  account,
  optional,
  reads,
  text,
  writes,
} from "../shapes.ts";

export const RunningTimer = Schema.Struct({
  date: Day,
  hours: optional(
    Hours,
    "Hours on the time log so far, the running stretch included."
  ),
  job: Named,
  running_for_seconds: optional(
    Schema.Int,
    "How long the running stretch has gone on."
  ),
  time_log_id: Id,
  work_item: text("The work item."),
});
export type RunningTimer = typeof RunningTimer.Type;

export const getTimer = defineFunction({
  ...reads,
  description:
    "The timer running now for the person the account signed in as, if one is: its job, its time log and how long it has run.",
  error: Failure,
  id: "zoho-people::timers::get",
  input: Schema.Struct({ account }),
  output: Schema.Struct({
    timer: optional(
      RunningTimer,
      "The running timer; none when no timer runs."
    ),
  }),
});

export const startTimer = defineFunction({
  ...writes,
  description:
    "Starts a timer on a job for today, as the Timer in Zoho People's time tracker does: a time log that grows until it is paused. Only for the person the account signed in as.",
  error: Failure,
  id: "zoho-people::timers::start",
  input: Schema.Struct({
    account,
    billable: optional(
      Schema.Boolean,
      "Whether the time is billable; billable unless false."
    ),
    date: Day.annotate({
      description: "The work day the time counts for, as YYYY-MM-DD.",
    }),
    description: optional(
      Schema.String.check(Schema.isMaxLength(250)),
      "What is being done, at most 250 characters."
    ),
    job_id: Id.annotate({
      description: "The job, from zoho-people::jobs::list.",
    }),
    work_item: optional(
      Schema.String.check(Schema.isMaxLength(500)),
      "A work item within the job, at most 500 characters."
    ),
  }),
  output: Schema.Struct({ time_log_id: Id }),
});

const TimerRef = Schema.Struct({
  account,
  time_log_id: Id.annotate({
    description: "The timer's time log, from zoho-people::timers::get.",
  }),
});

export const pauseTimer = defineFunction({
  ...writes,
  description:
    "Pauses a running timer of the person's own, which is how Zoho stops one: the time so far stays on its time log. The worker first reads whose the time log is, and refuses anybody else's with NotTheirTime.",
  error: OwnedFailure,
  id: "zoho-people::timers::pause",
  input: TimerRef,
  output: Schema.Struct({ ok: Schema.Literal(true) }),
});

export const resumeTimer = defineFunction({
  ...writes,
  description:
    "Runs a paused timer of the person's own again on the same time log. The worker first reads whose the time log is, and refuses anybody else's with NotTheirTime.",
  error: OwnedFailure,
  id: "zoho-people::timers::resume",
  input: TimerRef,
  output: Schema.Struct({ ok: Schema.Literal(true) }),
});

export const decideTimesheet = defineFunction({
  ...writes,
  description:
    "Approves or rejects a timesheet submitted to the person the account signed in as, whole or time log by time log.",
  error: Failure,
  id: "zoho-people::timesheets::decide",
  input: Schema.Struct({
    account,
    comment: text("A comment for the person whose timesheet it is."),
    decision: Schema.Literals(["approved", "rejected"]),
    id: Id.annotate({
      description: "The timesheet, from zoho-people::timesheets::list.",
    }),
    time_logs: optional(
      Schema.Record(Id, Schema.Literals(["approved", "rejected"])),
      "A decision per time log, by its id, where they differ; every time log follows decision unless given."
    ),
  }),
  output: Schema.Struct({ id: Id }),
});
