// Timesheets and another employee's time, once the person approved exactly that call and while what
// it names is what they read.
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import type { TimeLog } from "./contracts/time.ts";
import {
  createTimeLogFor,
  createTimesheet,
  decideTimesheet,
  deleteTimeLogs,
  updateTimeLogFor,
} from "./contracts/timesheets.ts";
import { heldTo, isNamed, isTimesheet } from "./held.ts";
import { timeLogOwnedBy } from "./owner.ts";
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
      return { before, id: yield* change(input, employee) };
    })
);

export const deleteTimeLogsLive = implement(deleteTimeLogs, (input) =>
  Effect.gen(function* deleteOwn() {
    yield* requirePersonApproval(deleteTimeLogs);
    const { account, time_logs: logs } = input;
    const before = yield* Effect.all(
      logs.map(({ approval_now, date, hours, id, job_name }) =>
        Effect.gen(function* isIt() {
          const row = yield* timeLogOwnedBy({ account, id });
          const there = yield* asItWas({ account, id }, row);
          yield* isInState(there, approval_now);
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

export const decideTimesheetLive = implement(decideTimesheet, (input) =>
  Effect.gen(function* decideIt() {
    yield* requirePersonApproval(decideTimesheet);
    const every = yield* isTimesheet(input);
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
