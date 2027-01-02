/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Timers on the person's own time, which run without asking. Zoho lets a
// timer run only for the person who started it, and its "stop" pauses: the time log stays.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import {
  Day,
  Failure,
  Hours,
  Id,
  Named,
  account,
  optional,
  reads,
  text,
} from "../shapes.ts";
import { closed } from "./asking.ts";
import { AlreadySubmitted, OwnOpenFailure } from "./submitted.ts";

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
  title: "Show the running timer",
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
  title: "Start a timer",
  description:
    "Starts a timer on a job for today, as the Timer in Zoho People's time tracker does: a time log that grows until it is paused. Only for the person the account signed in as, and not on a day in a timesheet that is waiting for approval or approved (AlreadySubmitted).",
  error: Schema.Union([Failure, AlreadySubmitted]),
  id: "zoho-people::timers::start",
  input: closed(
    Schema.Struct({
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
    })
  ),
  onBehalf: "nobody_else",
  output: Schema.Struct({ time_log_id: Id }),
});

const TimerRef = closed(
  Schema.Struct({
    account,
    time_log_id: Id.annotate({
      description: "The timer's time log, from zoho-people::timers::get.",
    }),
  })
);

export const pauseTimer = defineFunction({
  title: "Pause a timer",
  description:
    "Pauses a running timer of the person's own, which is how Zoho stops one: the time so far stays on its time log. The worker first reads the time log, and refuses anybody else's with NotTheirTime, and one that is waiting for approval or approved with AlreadySubmitted.",
  error: OwnOpenFailure,
  id: "zoho-people::timers::pause",
  input: TimerRef,
  onBehalf: "nobody_else",
  output: Schema.Struct({ ok: Schema.Literal(true) }),
});

export const resumeTimer = defineFunction({
  title: "Resume a timer",
  description:
    "Runs a paused timer of the person's own again on the same time log. The worker first reads the time log, and refuses anybody else's with NotTheirTime, one that is waiting for approval or approved with AlreadySubmitted, and one that is running already.",
  error: OwnOpenFailure,
  id: "zoho-people::timers::resume",
  input: TimerRef,
  onBehalf: "nobody_else",
  output: Schema.Struct({ ok: Schema.Literal(true) }),
});
