// Time-tracker handlers: time logs and timesheets on Zoho's older API (dates in yyyy-MM-dd, which
// it takes when told), jobs, projects and clients on its newer one.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import {
  Listed,
  Row,
  at,
  given,
  idOf,
  leftOut,
  numberOf,
  string,
  unexpected,
} from "./answers.ts";
import {
  createTimeLog,
  listClients,
  listJobs,
  listProjects,
  listTimeLogs,
  listTimesheets,
  updateTimeLog,
} from "./contracts/time.ts";
import type {
  Job,
  ListedTimeLog,
  Project,
  TimeLog,
  Timesheet,
} from "./contracts/time.ts";
import { clockOf, clockOfMinutes, dayOf, hoursOf, inMinutes } from "./dates.ts";
import { dayNotSubmitted, isTimed, ownOpenTimeLog } from "./owner.ts";
import { ask, emailOf, formatFor } from "./people.ts";
import { service } from "./service.ts";
import { NotTheirTime } from "./shapes.ts";

const ISO = "yyyy-MM-dd";
// The older API's success: { response: { result } }.
export const Result = <S extends Schema.Top>(result: S) =>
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

const loggedHours = (row: typeof Row.Type) => {
  const hours = hoursOf(row.hours);
  if (hours !== undefined && Number.isFinite(hours)) {
    return hours;
  }
  const seconds = numberOf(row.totaltime);
  return seconds === undefined
    ? null
    : Math.round((seconds / 3600) * 100) / 100;
};

const timeLogOf = (
  row: Record<string, unknown>,
  format: string
): typeof ListedTimeLog.Type | undefined => {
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
    hours: loggedHours(row),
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
    return {
      ...leftOut(rows.length - read.length),
      more: body.response.isNextAvailable === true,
      time_logs: read,
    };
  })
);

const LoggedAnswer = Result(
  Schema.Array(Schema.Struct({ timeLogId: Schema.String }))
);

const howLong = (input: { hours?: number; from?: string; to?: string }) => ({
  fromTime: input.from,
  hours: input.hours === undefined ? undefined : inMinutes(input.hours),
  toTime: input.to,
});

/** The id Zoho gives a time log it has written; undefined for one that is no id. */
const loggedId = (body: typeof LoggedAnswer.Type) =>
  idOf(body.response.result?.[0]?.timeLogId);

export const create = (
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

const BILLINGS: ReadonlySet<unknown> = new Set(Object.values(BILLING));

/** A text, or none: Zoho leaves an empty one out. Anything else there is not known to be none. */
const isTextOrNone = Schema.is(Schema.NullishOr(Schema.String));

/** A change must be able to restore the original duration, billing status and text. */
const isWhole = (
  row: typeof Row.Type,
  read: typeof ListedTimeLog.Type
): read is TimeLog =>
  isTextOrNone(row.description) &&
  isTextOrNone(row.taskName) &&
  read.hours !== null &&
  BILLINGS.has(string(row.billingStatus)?.toLowerCase()) &&
  (String(row.type) !== "1" ||
    (read.from !== undefined && read.to !== undefined));

/** Fails when a change is to the day or length of a time log a timer made. */
export const keepsStretches = (
  row: typeof Row.Type,
  { date, from, hours, id }: typeof updateTimeLog.input.Type
) =>
  isTimed(row) && (date ?? from ?? hours) !== undefined
    ? Effect.fail(new NotTheirTime({ time_log_id: id, why: "made_by_a_timer" }))
    : Effect.void;

/** The time log as it is before a change, to hand back; fails when it could not be set back. */
export const asItWas = Effect.fnUntraced(function* asItWas(
  {
    account,
    id,
  }: { readonly account?: string | undefined; readonly id: string },
  row: typeof Row.Type
) {
  const before = timeLogOf(row, yield* formatFor(account));
  if (before === undefined || !isWhole(row, before)) {
    return yield* new NotTheirTime({ time_log_id: id, why: "unreadable" });
  }
  return before;
});

/** How long as Zoho takes it: as the call says, else as it was. */
const lengthOf = (
  { from, hours, to }: typeof updateTimeLog.input.Type,
  before: TimeLog
) => {
  if ((from ?? hours ?? to) !== undefined) {
    return howLong(given({ from, hours, to }));
  }
  return before.from === undefined || before.to === undefined
    ? howLong({ hours: before.hours })
    : howLong({ from: before.from, to: before.to });
};

/**
 * The change laid over the time log as it was. Zoho's page asks for the job and the day only where they
 * change, and does not say that it keeps anything else a call leaves out, so the rest goes out as it
 * was; but not the length of one a timer made, which would take the place of the stretches it ran.
 * https://www.zoho.com/people/api/timesheet/modify-timelogs.html
 */
export const change = (
  input: typeof updateTimeLog.input.Type,
  employee: string | undefined,
  { before, row }: { readonly before: TimeLog; readonly row: typeof Row.Type }
) =>
  Effect.gen(function* changeTime() {
    // This address names somebody to Zoho; it does not say whose the time log is.
    const user = yield* emailOf(input.account, employee);
    const body = yield* ask({
      account: input.account,
      method: "POST",
      path: "/people/api/timetracker/edittimelog",
      query: {
        billingStatus: billing(input.billable ?? before.billable),
        dateFormat: ISO,
        description: input.description ?? before.description,
        jobId: input.job_id,
        timeLogId: input.id,
        user,
        workDate: input.date,
        workItem: input.work_item ?? before.work_item,
        ...(isTimed(row) ? undefined : lengthOf(input, before)),
      },
    }).pipe(service.as(LoggedAnswer));
    return loggedId(body) ?? input.id;
  });

// The contract refuses an employee here, so this is always the person's own time.
export const createTimeLogLive = implement(createTimeLog, (input) =>
  Effect.gen(function* logOwn() {
    const { account, date } = input;
    const user = yield* emailOf(account, undefined);
    yield* dayNotSubmitted({ account, date, user });
    return yield* create(input, user);
  })
);

export const updateTimeLogLive = implement(updateTimeLog, (input) =>
  Effect.gen(function* changeOwn() {
    const { account, date, id } = input;
    const row = yield* ownOpenTimeLog(account, id);
    yield* keepsStretches(row, input);
    const before = yield* asItWas(input, row);
    const user = yield* emailOf(account, undefined);
    if (date !== undefined && date !== before.date) {
      yield* dayNotSubmitted({ account, date, user });
    }
    return { before, id: yield* change(input, user, { before, row }) };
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
    return { jobs, more, ...leftOut(rows.length - jobs.length) };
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
      return { more, projects, ...leftOut(rows.length - projects.length) };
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
      const clients = rows.flatMap((row) => named(row.id, row.name) ?? []);
      return { clients, more, ...leftOut(rows.length - clients.length) };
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
    return {
      ...leftOut(rows.length - sheets.length),
      more: rows.length === limit,
      timesheets: sheets,
    };
  })
);
