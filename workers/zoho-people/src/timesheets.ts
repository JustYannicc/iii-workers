// Timesheets and another employee's time, once the person approved exactly that call and while what
// it names is what they read.
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import {
  Row,
  at,
  codeOf,
  given,
  idOf,
  numberOf,
  refusedInside,
  string,
  unexpected,
} from "./answers.ts";
import type { TimeLog } from "./contracts/time.ts";
import {
  createTimeLogFor,
  createTimesheet,
  decideTimesheet,
  deleteTimeLogs,
  deleteTimesheet,
  updateTimeLogFor,
} from "./contracts/timesheets.ts";
import { decidedAmong, heldTo, isNamed, isTimesheet } from "./held.ts";
import { ownOpenTimeLog, timeLogOwnedBy } from "./owner.ts";
import { ask, emailOf } from "./people.ts";
import { service } from "./service.ts";
import { Result, asItWas, change, create, keepsStretches } from "./time.ts";

const ISO = "yyyy-MM-dd";

/** The time log is as far in its approval as the person read. */
const isInState = ({ approval }: TimeLog, asked: string) =>
  heldTo(
    "time log",
    approval?.toLowerCase() === asked,
    approval === undefined ? "not_found" : "reads_otherwise"
  );

export const createTimeLogForLive = implement(
  createTimeLogFor,
  ({ employee, job_name, ...input }) =>
    Effect.gen(function* logTheirs() {
      yield* requirePersonApproval(createTimeLogFor);
      yield* isNamed("job", input.account, input.job_id, job_name);
      return yield* create(input, employee);
    })
);

export const updateTimeLogForLive = implement(
  updateTimeLogFor,
  ({ approval_now, date_now, employee, job_name, job_name_now, ...input }) =>
    Effect.gen(function* changeTheirs() {
      yield* requirePersonApproval(updateTimeLogFor);
      const { account, id } = input;
      const row = yield* timeLogOwnedBy({ account, employee, id });
      yield* keepsStretches(row, input);
      const before = yield* asItWas(input, row);
      yield* isInState(before, approval_now);
      yield* heldTo(
        "time log",
        before.date === date_now && before.job.name === job_name_now
      );
      yield* isNamed("job", input.account, input.job_id, job_name);
      return { before, id: yield* change(input, employee, { before, row }) };
    })
);

export const deleteTimeLogsLive = implement(deleteTimeLogs, (input) =>
  Effect.gen(function* deleteOwn() {
    yield* requirePersonApproval(deleteTimeLogs);
    const { account, time_logs: logs } = input;
    const before = yield* Effect.all(
      logs.map(({ date, hours, id, job_name }) =>
        Effect.gen(function* isIt() {
          const row = yield* ownOpenTimeLog(account, id, "deletion");
          const there = yield* asItWas({ account, id }, row);
          yield* heldTo(
            "time log",
            there.date === date &&
              there.hours === hours &&
              there.job.name === job_name
          );
          return there;
        })
      )
    );
    yield* ask({
      account,
      method: "POST",
      path: "/people/api/timetracker/deletetimelog",
      query: { timeLogId: logs.map(({ id }) => id).join(",") },
    });
    return { before, deleted: logs.length };
  })
);

export const createTimesheetLive = implement(createTimesheet, (input) =>
  Effect.gen(function* timesheet() {
    yield* requirePersonApproval(createTimesheet);
    yield* isNamed("job", input.account, input.job_id, input.job_name);
    yield* isNamed(
      "project",
      input.account,
      input.project_id,
      input.project_name
    );
    const user = yield* emailOf(input.account, input.employee);
    const body = yield* ask({
      account: input.account,
      method: "POST",
      path: "/people/api/timetracker/createtimesheet",
      query: {
        dateFormat: ISO,
        description: input.description,
        fromDate: input.from,
        jobId: input.job_id,
        projectId: input.project_id,
        sendforApproval: input.submit,
        timesheetName: input.name,
        toDate: input.to,
        user,
      },
    }).pipe(
      service.as(
        Result(
          Schema.Struct({
            timesheetId: Schema.optionalKey(Schema.Array(Schema.String)),
          })
        )
      )
    );
    return { ids: body.response.result?.timesheetId ?? [] };
  })
);

const Deleted = Result(
  Schema.Struct({
    skippedInfo: Schema.optionalKey(Schema.Array(Row)),
    timesheetId: Schema.optionalKey(Schema.Array(Schema.Unknown)),
  })
);

/** https://www.zoho.com/people/api/timesheet/delete-timesheets.html */
export const deleteTimesheetLive = implement(deleteTimesheet, (input) =>
  Effect.gen(function* deleteSheet() {
    yield* requirePersonApproval(deleteTimesheet);
    const { account, from, hours_now, id, name, status_now, to } = input;
    const { details, logs } = yield* isTimesheet(input);
    const status = string(at(details, "status"))?.toLowerCase();
    yield* heldTo(
      "timesheet",
      status === status_now,
      status === undefined ? "not_found" : "reads_otherwise"
    );
    // The list gives hours and minutes, this answer minutes alone.
    const minutes = numberOf(at(details, "totalHours"));
    yield* heldTo(
      "timesheet",
      minutes === Math.round(hours_now * 60),
      minutes === undefined ? "not_found" : "reads_otherwise"
    );
    const rows = yield* logs;
    const time_logs = yield* Effect.all(
      rows.map((row) =>
        asItWas({ account, id: idOf(row.timelogId) ?? "" }, row)
      )
    );
    const { response } = yield* ask({
      account,
      method: "POST",
      path: "/people/api/timetracker/deletetimesheet",
      query: { timesheetId: id },
    }).pipe(service.as(Deleted));
    // Zoho answers success for a timesheet it left where it is, and says so beside it.
    const { skippedInfo: skipped = [], timesheetId: gone = [] } =
      response.result ?? {};
    if (!gone.some((one) => idOf(one) === id)) {
      return yield* skipped.length === 0
        ? unexpected("Zoho did not say the timesheet was deleted")
        : refusedInside(codeOf({ errors: skipped }));
    }
    return {
      before: {
        time_logs,
        timesheet: {
          from,
          hours: hours_now,
          id,
          name,
          status: status_now,
          to,
          ...given({ description: string(at(details, "desc")) }),
        },
      },
      id,
    };
  })
);

export const decideTimesheetLive = implement(decideTimesheet, (input) =>
  Effect.gen(function* decideIt() {
    yield* requirePersonApproval(decideTimesheet);
    const { logs } = yield* isTimesheet(input);
    const every =
      input.time_logs === undefined
        ? []
        : yield* decidedAmong(input.time_logs, yield* logs);
    yield* ask({
      account: input.account,
      method: "POST",
      path: "/people/api/timetracker/approvetimesheet",
      query: {
        approvalStatus: input.decision,
        comments: input.comment,
        timeLogs:
          input.time_logs === undefined
            ? undefined
            : JSON.stringify(
                // Zoho does not say what becomes of a time log left out, so none is.
                Object.fromEntries([
                  ...every.map((id) => [id, input.decision]),
                  ...input.time_logs.map(({ decision, id }) => [id, decision]),
                ])
              ),
        timesheetId: input.id,
      },
    });
    return { id: input.id };
  })
);
