// What every change goes through once the person approved it: that the id in the call still names
// what they read. An id says nothing to a person, so a call carries names, days and whose it is too,
// and nothing is changed when Zoho has it otherwise, or does not say.
import { Effect, Predicate, Schema } from "effect";

import { Row, at, idOf, numberOf, string } from "./answers.ts";
import { NotWhatWasApproved } from "./contracts/asking.ts";
import { clockOfMinutes, dayOf, formatDate, timeOf } from "./dates.ts";
import { myRecord, recordIdOf, typeOf } from "./employees.ts";
import { ask, emailOf, formatFor, sameEmail } from "./people.ts";
import { service } from "./service.ts";

type What = NotWhatWasApproved["what"];

/** Fails with NotWhatWasApproved unless `holds`. */
export const heldTo = (
  what: What,
  holds: boolean,
  reason: NotWhatWasApproved["reason"] = "reads_otherwise"
) =>
  holds ? Effect.void : Effect.fail(new NotWhatWasApproved({ reason, what }));

const notFound = (what: What) =>
  Effect.fail(new NotWhatWasApproved({ reason: "not_found", what }));

/** Each value asked for beside the one Zoho has: one it left out was not found. */
const reads = (
  what: What,
  pairs: readonly (readonly [
    asked: string | number | undefined,
    there: string | number | undefined,
  ])[]
) =>
  heldTo(
    what,
    pairs.every(([, there]) => there !== undefined),
    "not_found"
  ).pipe(
    Effect.andThen(
      heldTo(
        what,
        pairs.every(([asked, there]) => asked === there)
      )
    )
  );

const Data = Schema.Struct({ data: Row });
const Result = Schema.Struct({ result: Row });

interface Approved {
  readonly account?: string | undefined;
  readonly employee_name?: string | undefined;
  readonly id: string;
}

/** The request is the person's own, or the named employee's. */
const isWhose = Effect.fnUntraced(function* isWhose(
  { account, employee_name }: Approved,
  owner: { readonly id: unknown; readonly name: unknown }
) {
  if (employee_name !== undefined) {
    return yield* reads("request", [[employee_name, string(owner.name)]]);
  }
  const id = idOf(owner.id);
  yield* heldTo("request", id !== undefined, "not_found");
  return yield* heldTo(
    "request",
    id === (yield* myRecord(account)),
    "somebody_elses"
  );
});

interface Range {
  readonly from: string;
  readonly to: string;
}

/** https://www.zoho.com/people/api/v3/leave-tracker/specificleave.html */
export const isLeave = Effect.fnUntraced(function* isLeave(
  leave: Approved & Range & { readonly type_name: string }
) {
  const { account, id } = leave;
  const format = yield* formatFor(account);
  const { data } = yield* ask({
    account,
    method: "GET",
    params: { id },
    path: "/api/v3/leave-tracker/leaves/{id}",
  }).pipe(service.as(Data));
  yield* reads("request", [
    [id, idOf(data.leave_id)],
    [leave.from, dayOf(data.from_date, format)],
    [leave.to, dayOf(data.to_date, format)],
    [leave.type_name, string(at(data.leave_type, "name"))],
  ]);
  yield* isWhose(leave, {
    id: at(data.employee, "zoho_id"),
    name: at(data.employee, "name"),
  });
});

/** https://www.zoho.com/people/api/v3/leave/compensatory/specific-compoff.html */
export const isCompOff = Effect.fnUntraced(function* isCompOff(
  request: Approved & { readonly worked: string }
) {
  const { account, id } = request;
  const format = yield* formatFor(account);
  const { data } = yield* ask({
    account,
    method: "GET",
    params: { id },
    path: "/api/v3/leave-tracker/compensatory/{id}",
  }).pipe(service.as(Data));
  yield* reads("request", [
    [id, idOf(data.compensatory_id)],
    [request.worked, dayOf(at(data.worked_day, "worked_date"), format)],
  ]);
  yield* isWhose(request, {
    id: at(data.employee, "zoho_id"),
    name: at(data.employee, "name"),
  });
});

/** https://www.zoho.com/people/api/v3/leave-tracker/specificgrant.html */
export const isGrant = Effect.fnUntraced(function* isGrant(
  grant: Approved & {
    readonly count: number;
    readonly effective: string;
    readonly type_name: string;
  }
) {
  const { account, id } = grant;
  const format = yield* formatFor(account);
  const { data } = yield* ask({
    account,
    method: "GET",
    params: { id },
    path: "/api/v3/leave-tracker/grant/{id}",
  }).pipe(service.as(Data));
  yield* reads("request", [
    [id, idOf(data.grant_id)],
    [grant.count, numberOf(data.grant_count)],
    [grant.effective, dayOf(data.effective_from_date, format)],
    [grant.type_name, string(at(data.leave_type, "name"))],
  ]);
  yield* isWhose(grant, {
    id: at(data.employee, "record_id"),
    name: at(data.employee, "name"),
  });
});

/** https://www.zoho.com/people/api/attendance/get-wfh-request-details.html */
export const isRemoteWork = Effect.fnUntraced(function* isRemoteWork(
  request: Approved & Range
) {
  const { account, id } = request;
  const format = yield* formatFor(account);
  const { result } = yield* ask({
    account,
    method: "GET",
    path: "/api/attendance/wfh/request",
    query: { recordId: id },
  }).pipe(service.as(Result));
  const there = result.requestDetails;
  const used = string(result.dateFormat) ?? format;
  yield* reads("request", [
    [id, idOf(at(there, "recordId"))],
    [request.from, dayOf(at(there, "fromDate"), used)],
    [request.to, dayOf(at(there, "toDate"), used)],
  ]);
  yield* isWhose(request, {
    id: at(there, "erecno"),
    name: at(there, "employeeName"),
  });
});

interface OnForm extends Approved {
  readonly form_id: string;
  readonly type_name: string;
}

const detailsOf = Effect.fnUntraced(function* detailsOf(
  { account, form_id, id }: OnForm,
  path: string
) {
  const format = yield* formatFor(account);
  const { result } = yield* ask({
    account,
    method: "GET",
    path,
    query: { formId: form_id, recordId: id },
  }).pipe(service.as(Result));
  return {
    there: result.details,
    used: string(result.dateFormat) ?? format,
  };
});

/** https://www.zoho.com/people/api/attendance/get-onduty-details.html */
export const isOnDuty = Effect.fnUntraced(function* isOnDuty(
  request: OnForm & Range
) {
  const { there, used } = yield* detailsOf(
    request,
    "/people/api/attendance/getODDetails"
  );
  yield* reads("request", [
    [request.id, idOf(at(there, "recordId"))],
    [request.from, dayOf(at(there, "startDate"), used)],
    [request.to, dayOf(at(there, "endDate"), used)],
    [request.type_name, string(at(there, "type"))],
  ]);
  yield* isWhose(request, {
    id: at(there, "erecno"),
    name: at(there, "employeeName"),
  });
});

/** https://www.zoho.com/people/api/attendance/get-permission-details.html */
export const isPermission = Effect.fnUntraced(function* isPermission(
  request: OnForm & Range & { readonly date: string }
) {
  const { there, used } = yield* detailsOf(
    request,
    "/people/api/attendance/getPermissionDetails"
  );
  yield* reads("request", [
    [request.id, idOf(at(there, "recordId"))],
    [request.date, dayOf(at(there, "date"), used)],
    [request.from, clockOfMinutes(numberOf(at(there, "fromTime")))],
    [request.to, clockOfMinutes(numberOf(at(there, "toTime")))],
    [request.type_name, string(at(there, "permissionName"))],
  ]);
  yield* isWhose(request, {
    id: at(there, "erecno"),
    name: at(there, "employeeName"),
  });
});

interface Entry extends Pick<Approved, "account" | "id"> {
  readonly date: string;
  readonly employee?: string | undefined;
}

/**
 * The attendance entry of that id, once Zoho said it is of that day and the employee's, or without
 * one the person's own.
 * https://www.zoho.com/people/api/v3/attendance/entries/get-specific.html
 */
export const entryOf = Effect.fnUntraced(function* entryOf(entry: Entry) {
  const { account, date, employee, id } = entry;
  const format = yield* formatFor(account);
  const email = yield* emailOf(account, employee);
  const { data } = yield* ask({
    account,
    method: "GET",
    params: { id },
    path: "/api/v3/attendance/entries/{id}",
    query: { date: formatDate(date, format) },
  }).pipe(service.as(Data));
  yield* reads("attendance entry", [
    [id, idOf(data.entry_id)],
    [date, dayOf(data.origin_day, format)],
  ]);
  const owner = string(at(data.employee, "mail_id"));
  yield* heldTo("attendance entry", owner !== undefined, "not_found");
  yield* heldTo(
    "attendance entry",
    sameEmail(owner ?? "", email),
    employee === undefined ? "somebody_elses" : "reads_otherwise"
  );
  return { data, format };
});

/** A time without its seconds: a call and Zoho may give them or not. */
const toMinute = (time: string | undefined) => time?.slice(0, 16);

/** What Zoho gives where there is nothing: null, empty, or the "-" it writes for it. */
const NOTHING: ReadonlySet<unknown> = new Set([undefined, null, "", "-"]);

/**
 * The attendance entry is the employee's, with the times the person read; hands those on. A time
 * the call leaves out has to be missing at Zoho too.
 */
export const isEntry = Effect.fnUntraced(function* isEntry(
  entry: Entry & {
    readonly check_in_now?: string | undefined;
    readonly check_out_now?: string | undefined;
  }
) {
  const { data, format } = yield* entryOf(entry);
  const punched = (side: "punch_in" | "punch_out") => {
    const there = data[side];
    // Whatever is there and is no punch cannot be read: that is not "no time".
    const punch = Predicate.isObject(there) ? at(there, "punch") : there;
    const time = timeOf(at(there, "punch"), format);
    return { isUnread: !NOTHING.has(punch) && time === undefined, time };
  };
  const [came, left] = [punched("punch_in"), punched("punch_out")];
  yield* heldTo(
    "attendance entry",
    !came.isUnread && !left.isUnread,
    "not_found"
  );
  yield* heldTo(
    "attendance entry",
    toMinute(entry.check_in_now) === toMinute(came.time) &&
      toMinute(entry.check_out_now) === toMinute(left.time)
  );
  return { check_in: came.time, check_out: left.time };
});

/** A job or a project is called what the person read. */
export const isNamed = Effect.fnUntraced(function* isNamed(
  what: "job" | "project",
  account: string | undefined,
  id: string | undefined,
  name: string | undefined
) {
  if (id === undefined) {
    return;
  }
  const { data } = yield* ask({
    account,
    method: "GET",
    params: { id },
    path:
      what === "job"
        ? "/api/v3/time-tracker/jobs/{id}"
        : "/api/v3/time-tracker/projects/{id}",
  }).pipe(service.as(Data));
  yield* reads(what, [
    [id, idOf(data.id)],
    [name, string(data.name)],
  ]);
});

/** The leave type is one the employee has, called what the person read. */
export const isLeaveType = Effect.fnUntraced(function* isLeaveType(input: {
  readonly account?: string | undefined;
  readonly employee?: string | undefined;
  readonly type_id: string;
  readonly type_name: string;
}) {
  const { account, employee, type_id, type_name } = input;
  const email = yield* emailOf(account, employee);
  const id = yield* recordIdOf(yield* service.find(account), email);
  const { leavetypes = [] } = yield* ask({
    account,
    method: "GET",
    path: "/people/api/v2/leavetracker/reports/user",
    query: { employee: id },
  }).pipe(
    service.as(
      Schema.Struct({ leavetypes: Schema.optionalKey(Schema.Array(Row)) })
    )
  );
  const found = leavetypes.map(typeOf).find((type) => type?.id === type_id);
  yield* reads("leave type", [[type_name, found?.name]]);
});

interface Decision {
  readonly date: string;
  readonly id: string;
  readonly job_name: string;
}

/**
 * The timesheet is the one the person read. When the call decides some of its time logs otherwise,
 * hands on the ids of all of them.
 * https://www.zoho.com/people/api/timesheet/get-timesheets-details.html
 */
export const isTimesheet = Effect.fnUntraced(function* isTimesheet(
  sheet: Pick<Approved, "account" | "id"> &
    Range & {
      readonly employee: string;
      readonly name: string;
      readonly time_logs?: readonly Decision[] | undefined;
    }
) {
  const ISO = "yyyy-MM-dd";
  const { response } = yield* ask({
    account: sheet.account,
    method: "GET",
    path: "/people/api/timetracker/gettimesheetdetails",
    query: { dateFormat: ISO, timesheetId: sheet.id },
  }).pipe(service.as(Schema.Struct({ response: Result })));
  const { details, tsArr } = response.result;
  yield* reads("timesheet", [
    [sheet.id, idOf(at(details, "recordId"))],
    [sheet.name, string(at(details, "listName"))],
    [sheet.from, dayOf(at(details, "fromDate"), ISO)],
    [sheet.to, dayOf(at(details, "toDate"), ISO)],
    [
      sheet.employee.toLowerCase(),
      string(at(details, "employeeMailId"))?.trim().toLowerCase(),
    ],
  ]);
  if (sheet.time_logs === undefined) {
    return [];
  }
  const logs = yield* Schema.decodeUnknownEffect(Schema.Array(Row))(tsArr).pipe(
    Effect.catch(() => notFound("time log"))
  );
  yield* Effect.forEach(
    sheet.time_logs,
    (log) => {
      const there = logs.find((each) => idOf(each.timelogId) === log.id);
      return reads("time log", [
        [log.date, dayOf(there?.workDate, ISO)],
        [log.job_name, string(there?.jobName)],
      ]);
    },
    { discard: true }
  );
  return yield* Effect.all(
    logs.map(({ timelogId }) => {
      const id = idOf(timelogId);
      return id === undefined ? notFound("time log") : Effect.succeed(id);
    })
  );
});
