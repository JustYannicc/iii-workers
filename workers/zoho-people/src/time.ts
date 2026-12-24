// Time-tracker handlers: time logs and timesheets on Zoho's older API (dates in yyyy-MM-dd, which
// it takes when told), jobs, projects and clients on its newer one.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import {
  Listed,
  Row,
  at,
  given,
  idOf,
  numberOf,
  string,
  unexpected,
} from "./answers.ts";
import {
  createTimeLog,
  createTimeLogFor,
  createTimesheet,
  deleteTimeLogs,
  listClients,
  listJobs,
  listProjects,
  listTimeLogs,
  listTimesheets,
  describeCreateFor,
  describeUpdateFor,
  updateTimeLog,
  updateTimeLogFor,
} from "./contracts/time.ts";
import type { Job, Project, TimeLog, Timesheet } from "./contracts/time.ts";
import { clockOf, clockOfMinutes, dayOf, hoursOf } from "./dates.ts";
import { timeLogOwnedBy } from "./owner.ts";
import { ask, emailOf, formatFor } from "./people.ts";
import { service } from "./service.ts";

const ISO = "yyyy-MM-dd";
// The older API's success: { response: { result } }.
const Result = <S extends Schema.Top>(result: S) =>
  Schema.Struct({
    response: Schema.Struct({ result: Schema.optionalKey(result) }),
  });

const named = (id: unknown, name: unknown) => {
  const known = idOf(id);
  const called = string(name);
  return known === undefined || called === undefined
    ? undefined
    : { id: known, name: called };
};

const timeLogOf = (
  row: Record<string, unknown>,
  format: string
): TimeLog | undefined => {
  const id = idOf(row.timelogId);
  // Asked for in ISO; Zoho's own sample answers workDate in another format beside an ISO
  // db_workDate, so both are read.
  const date =
    dayOf(row.workDate, ISO) ??
    dayOf(string(row.db_workDate)?.slice(0, 10), ISO) ??
    dayOf(row.workDate, format);
  const job = named(row.jobId, row.jobName);
  if (id === undefined || date === undefined || job === undefined) {
    return undefined;
  }
  // type 1 is a range of the day; fromTime and toTime are then minutes since midnight.
  const range = String(row.type) === "1";
  return {
    billable: string(row.billingStatus)?.toLowerCase() === "billable",
    date,
    hours:
      hoursOf(row.hours) ??
      Math.round(((numberOf(row.totaltime) ?? 0) / 3600) * 100) / 100,
    id,
    job,
    running: row.isCurrentlyRunning === true,
    ...given({
      approval: string(row.approvalStatus),
      client: named(row.clientId, row.clientName),
      description: string(row.description),
      employee: string(row.employeeMailId),
      from: range
        ? (clockOfMinutes(row.fromTime) ?? clockOf(row.fromTimeInTimeFormat))
        : undefined,
      project: named(row.projectId, row.projectName),
      to: range
        ? (clockOfMinutes(row.toTime) ?? clockOf(row.toTimeInTimeFormat))
        : undefined,
      work_item: string(row.taskName),
    }),
  };
};

const BILLING = { false: "non-billable", true: "billable" } as const;
const billing = (billable: boolean | undefined) =>
  billable === undefined ? undefined : BILLING[`${billable}`];

export const listTimeLogsLive = implement(listTimeLogs, (input) =>
  Effect.gen(function* timeLogs() {
    const log = yield* EvlogLogger;
    const user = yield* emailOf(input.account, input.employee);
    const format = yield* formatFor(input.account);
    const limit = input.limit ?? 200;
    const body = yield* ask({
      account: input.account,
      method: "GET",
      path: "/people/api/timetracker/gettimelogs",
      query: {
        approvalStatus: input.approval,
        billingStatus: billing(input.billable),
        clientId: input.client_id,
        dateFormat: ISO,
        fromDate: input.from,
        jobId: input.job_id,
        limit,
        projectId: input.project_id,
        sIndex: input.offset,
        toDate: input.to,
        user,
      },
    }).pipe(
      service.as(
        Schema.Struct({
          response: Schema.Struct({
            isNextAvailable: Schema.optionalKey(Schema.Boolean),
            result: Schema.optionalKey(Schema.Array(Row)),
          }),
        })
      )
    );
    const rows = body.response.result ?? [];
    const read = rows.flatMap((row) => timeLogOf(row, format) ?? []);
    // A row that cannot be read is left out; the wide event says how many were.
    log.set({ "zoho-people": { dropped: rows.length - read.length } });
    // Zoho says isNextAvailable only when there is more.
    return { more: body.response.isNextAvailable === true, time_logs: read };
  })
);

const LoggedAnswer = Result(
  Schema.Array(Schema.Struct({ timeLogId: Schema.String }))
);

const howLong = (input: { hours?: number; from?: string; to?: string }) => ({
  fromTime: input.from,
  hours: input.hours,
  toTime: input.to,
});

const loggedId = (body: typeof LoggedAnswer.Type) =>
  body.response.result?.[0]?.timeLogId;

const create = (
  input: typeof createTimeLog.input.Type,
  employee: string | undefined
) =>
  Effect.gen(function* logTime() {
    const user = yield* emailOf(input.account, employee);
    const body = yield* ask({
      account: input.account,
      method: "POST",
      path: "/people/api/timetracker/addtimelog",
      query: {
        billingStatus: billing(input.billable),
        dateFormat: ISO,
        description: input.description,
        jobId: input.job_id,
        user,
        workDate: input.date,
        workItem: input.work_item,
        ...howLong(input),
      },
    }).pipe(service.as(LoggedAnswer));
    const id = loggedId(body);
    if (id === undefined) {
      return yield* unexpected("Zoho said the time was logged but gave no id");
    }
    return { id };
  });

const update = (
  input: typeof updateTimeLog.input.Type,
  employee: string | undefined
) =>
  Effect.gen(function* changeTime() {
    // The address below names somebody to Zoho; it does not say whose the time log is.
    yield* timeLogOwnedBy({ account: input.account, employee, id: input.id });
    const user = yield* emailOf(input.account, employee);
    const body = yield* ask({
      account: input.account,
      method: "POST",
      path: "/people/api/timetracker/edittimelog",
      query: {
        billingStatus: billing(input.billable),
        dateFormat: ISO,
        description: input.description,
        jobId: input.job_id,
        timeLogId: input.id,
        user,
        workDate: input.date,
        workItem: input.work_item,
        ...howLong(input),
      },
    }).pipe(service.as(LoggedAnswer));
    return { id: loggedId(body) ?? input.id };
  });

// The contract refuses an employee here, so this is always the person's own time.
export const createTimeLogLive = implement(createTimeLog, (input) =>
  create(input, undefined)
);

export const createTimeLogForLive = implement(
  createTimeLogFor,
  ({ employee, ...input }) =>
    Effect.gen(function* logTheirs() {
      yield* requirePersonApproval(createTimeLogFor);
      return yield* create(input, employee);
    })
);

export const updateTimeLogLive = implement(updateTimeLog, (input) =>
  update(input, undefined)
);

export const updateTimeLogForLive = implement(
  updateTimeLogFor,
  ({ employee, ...input }) =>
    Effect.gen(function* changeTheirs() {
      yield* requirePersonApproval(updateTimeLogFor);
      return yield* update(input, employee);
    })
);

const from = (account: string | undefined) =>
  account === undefined ? "the default account" : `account ${account}`;

const duration = (input: {
  readonly hours?: number;
  readonly from?: string;
  readonly to?: string;
}) =>
  input.hours === undefined
    ? `${input.from} to ${input.to}`
    : `${input.hours} hours`;

/** What a time log becomes, each only when given. */
const changes = (input: typeof updateTimeLogFor.input.Type) =>
  [
    input.date === undefined ? undefined : `day ${input.date}`,
    input.hours === undefined && input.from === undefined
      ? undefined
      : duration(input),
    input.job_id === undefined ? undefined : `job ${input.job_id}`,
    input.billable === undefined
      ? undefined
      : `${input.billable ? "" : "not "}billable`,
    input.work_item === undefined ? undefined : `item "${input.work_item}"`,
    input.description === undefined
      ? undefined
      : `description "${input.description}"`,
  ].filter((each) => each !== undefined);

export const describeCreateForLive = implementDescription(
  describeCreateFor,
  (input: typeof createTimeLogFor.input.Type) =>
    `Log ${duration(input)} on ${input.date} for ${input.employee} in Zoho People, job ${input.job_id}${input.description === undefined ? "" : `, "${input.description}"`}, from ${from(input.account)}`
);

export const describeUpdateForLive = implementDescription(
  describeUpdateFor,
  (input: typeof updateTimeLogFor.input.Type) =>
    `Change ${input.employee}'s time log ${input.id} in Zoho People to: ${changes(input).join(", ") || "nothing new"}; from ${from(input.account)}`
);

export const deleteTimeLogsLive = implement(deleteTimeLogs, (input) =>
  Effect.gen(function* deleteOwn() {
    const ids = [...new Set(input.ids)];
    yield* Effect.forEach(
      ids,
      (id) => timeLogOwnedBy({ account: input.account, id }),
      { concurrency: 5, discard: true }
    );
    yield* ask({
      account: input.account,
      method: "POST",
      path: "/people/api/timetracker/deletetimelog",
      query: { timeLogId: ids.join(",") },
    });
    return { deleted: ids.length };
  })
);

const listOf = (body: typeof Listed.Type) => ({
  more: body.is_next_available ?? false,
  rows: body.data ?? [],
});
const STATUS = {
  all: undefined,
  completed: "COMPLETED",
  "in-progress": "IN_PROGRESS",
} as const;
const statusOf = (status: keyof typeof STATUS | undefined) =>
  status === undefined ? undefined : STATUS[status];
const searchOf = (search: string | undefined) =>
  search === undefined
    ? {}
    : { search_match_type: "CONTAINS", search_text: search };

export const listJobsLive = implement(listJobs, (input) =>
  Effect.gen(function* jobList() {
    const format = yield* formatFor(input.account);
    const body = yield* ask({
      account: input.account,
      method: "GET",
      path: "/api/v3/time-tracker/jobs",
      query: {
        assigned_users:
          input.employee === undefined
            ? undefined
            : JSON.stringify([input.employee]),
        include_client_details: true,
        include_logged_hours: true,
        job_status: statusOf(input.status),
        limit: input.limit,
        offset: input.offset,
        project_ids:
          input.project_id === undefined
            ? undefined
            : JSON.stringify([input.project_id]),
        ...searchOf(input.search),
      },
    }).pipe(service.as(Listed));
    const { more, rows } = listOf(body);
    const jobs: Job[] = rows.flatMap((row) => {
      const id = idOf(row.id);
      const name = string(row.name);
      return id === undefined || name === undefined
        ? []
        : [
            {
              billable: string(row.billable_status) === "BILLABLE",
              id,
              name,
              ...given({
                client: named(at(row.client, "id"), at(row.client, "name")),
                status: string(row.status),
                end: dayOf(row.end_date, format),
                estimated_hours: hoursOf(row.estimated_hours),
                logged_hours: hoursOf(row.total_logged_hours),
                project: named(at(row.project, "id"), at(row.project, "name")),
                start: dayOf(row.start_date, format),
              }),
            },
          ];
    });
    return { jobs, more };
  })
);

export const listProjectsLive = implement(listProjects, (input) =>
  ask({
    account: input.account,
    method: "GET",
    path: "/api/v3/time-tracker/projects",
    query: {
      assigned_users:
        input.employee === undefined
          ? undefined
          : JSON.stringify([input.employee]),
      limit: input.limit,
      offset: input.offset,
      project_status: statusOf(input.status),
      ...searchOf(input.search),
    },
  }).pipe(
    service.as(Listed),
    Effect.map((body) => {
      const { more, rows } = listOf(body);
      const projects: Project[] = rows.flatMap((row) => {
        const project = named(row.id, row.name);
        return project === undefined
          ? []
          : [
              {
                ...project,
                ...given({
                  client: named(at(row.client, "id"), at(row.client, "name")),
                  status: string(row.status),
                }),
              },
            ];
      });
      return { more, projects };
    })
  )
);

export const listClientsLive = implement(listClients, (input) =>
  ask({
    account: input.account,
    method: "GET",
    path: "/api/v3/time-tracker/clients",
    query: {
      limit: input.limit,
      offset: input.offset,
      ...searchOf(input.search),
    },
  }).pipe(
    service.as(Listed),
    Effect.map((body) => {
      const { more, rows } = listOf(body);
      return {
        clients: rows.flatMap((row) => named(row.id, row.name) ?? []),
        more,
      };
    })
  )
);

export const listTimesheetsLive = implement(listTimesheets, (input) =>
  Effect.gen(function* timesheets() {
    const user = yield* emailOf(input.account, input.employee);
    const limit = input.limit ?? 200;
    const body = yield* ask({
      account: input.account,
      method: "GET",
      path: "/people/api/timetracker/gettimesheet",
      query: {
        approvalStatus: input.status,
        dateFormat: ISO,
        fromDate: input.from,
        limit,
        sIndex: input.offset,
        toDate: input.to,
        user,
      },
    }).pipe(service.as(Result(Schema.Array(Row))));
    const rows = body.response.result ?? [];
    const sheets: Timesheet[] = rows.flatMap((row) => {
      const id = idOf(row.recordId);
      const name = string(row.timesheetName);
      return id === undefined || name === undefined
        ? []
        : [
            {
              id,
              name,
              ...given({
                billable_hours: hoursOf(row.billableHours),
                description: string(row.description),
                from: dayOf(row.fromDate, ISO),
                hours: hoursOf(row.totalHours),
                non_billable_hours: hoursOf(row.nonbillableHours),
                status: string(row.status),
                to: dayOf(row.toDate, ISO),
              }),
            },
          ];
    });
    return { more: rows.length === limit, timesheets: sheets };
  })
);

export const createTimesheetLive = implement(createTimesheet, (input) =>
  Effect.gen(function* timesheet() {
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
