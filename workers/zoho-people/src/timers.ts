// Timer and timesheet-decision handlers, on the time tracker's older API like the time logs.
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";

import {
  Row,
  at,
  given,
  idOf,
  numberOf,
  string,
  unexpected,
} from "./answers.ts";
import {
  decideTimesheet,
  getTimer,
  pauseTimer,
  resumeTimer,
  startTimer,
} from "./contracts/timers.ts";
import type { RunningTimer } from "./contracts/timers.ts";
import { dayOf } from "./dates.ts";
import { ownTimer } from "./owner.ts";
import { ask, emailOf } from "./people.ts";
import { service } from "./service.ts";

const ISO = "yyyy-MM-dd";
const TIMER = "/people/api/timetracker/timer";
const Answer = <S extends Schema.Top>(result: S) =>
  Schema.Struct({
    response: Schema.Struct({ result: Schema.optionalKey(result) }),
  });

const runningOf = (row: Record<string, unknown>): RunningTimer | undefined => {
  const id = idOf(row.timelogId);
  const date = dayOf(row.workDate, ISO);
  const jobId = idOf(row.jobId);
  const jobName = string(row.jobName);
  if (
    id === undefined ||
    date === undefined ||
    jobId === undefined ||
    jobName === undefined
  ) {
    return undefined;
  }
  const total = numberOf(row.totaltime);
  const diff = numberOf(row.diff);
  return {
    date,
    job: { id: jobId, name: jobName },
    time_log_id: id,
    ...given({
      hours:
        total === undefined
          ? undefined
          : Math.round((total / 3600) * 100) / 100,
      running_for_seconds: diff === undefined ? undefined : Math.round(diff),
      work_item: string(row.taskName),
    }),
  };
};

export const getTimerLive = implement(getTimer, (input) =>
  ask({
    account: input.account,
    method: "GET",
    path: "/people/api/timetracker/getcurrentlyrunningtimer",
    query: { dateFormat: ISO },
  }).pipe(
    service.as(Answer(Row)),
    Effect.map((body) => {
      // Zoho gives result only while a timer runs.
      const row = body.response.result;
      const timer =
        row === undefined || at(row, "isRunning") === false
          ? undefined
          : runningOf(row);
      return timer === undefined ? {} : { timer };
    })
  )
);

export const startTimerLive = implement(startTimer, (input) =>
  Effect.gen(function* start() {
    const user = yield* emailOf(input.account, undefined);
    const body = yield* ask({
      account: input.account,
      method: "POST",
      path: TIMER,
      query: {
        billingStatus: input.billable === false ? "non-billable" : "billable",
        dateFormat: ISO,
        description: input.description,
        jobId: input.job_id,
        timer: "start",
        user,
        workDate: input.date,
        workItem: input.work_item,
      },
    }).pipe(service.as(Answer(Schema.Array(Row))));
    const id = idOf(body.response.result?.[0]?.timeLogId);
    if (id === undefined) {
      return yield* unexpected(
        "Zoho said the timer started but gave no time log id"
      );
    }
    return { time_log_id: id };
  })
);

// Zoho's own words: stop pauses a timer, start resumes it. Zoho takes any time log's id here, so
// whose it is is read first.
const toggle =
  (timer: "start" | "stop") =>
  (input: { account?: string; time_log_id: string }) =>
    ownTimer(input).pipe(
      Effect.andThen(
        ask({
          account: input.account,
          method: "POST",
          path: TIMER,
          query: { timeLogId: input.time_log_id, timer },
        })
      ),
      Effect.as({ ok: true as const })
    );

export const pauseTimerLive = implement(pauseTimer, toggle("stop"));
export const resumeTimerLive = implement(resumeTimer, toggle("start"));

export const decideTimesheetLive = implement(decideTimesheet, (input) =>
  ask({
    account: input.account,
    method: "POST",
    path: "/people/api/timetracker/approvetimesheet",
    query: {
      approvalStatus: input.decision,
      comments: input.comment,
      timeLogs:
        input.time_logs === undefined
          ? undefined
          : JSON.stringify(input.time_logs),
      timesheetId: input.id,
    },
  }).pipe(Effect.as({ id: input.id }))
);
