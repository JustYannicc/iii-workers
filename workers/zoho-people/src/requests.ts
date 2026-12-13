// Handlers of the requests beside leave. Work from home, on duty and permissions are on Zoho's
// older attendance API (dates in the organisation's format; some answers name the format they
// used, which is then read); compensatory off and leave grants on its newer leave API.
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";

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
  cancelCompOff,
  cancelGrant,
  cancelOnDuty,
  cancelPermission,
  cancelRemoteWork,
  createCompOff,
  createGrant,
  createOnDuty,
  createPermission,
  createRemoteWork,
  listCompOff,
  listGrants,
  listOnDuty,
  listOnDutyTypes,
  listPermissionTypes,
  listPermissions,
  listRemoteWork,
} from "./contracts/requests.ts";
import type {
  CompOff,
  Grant,
  OnDuty,
  Permission,
  RemoteWork,
} from "./contracts/requests.ts";
import { clockOfMinutes, dayOf, formatDate, minutesOf } from "./dates.ts";
import { recordIdOf } from "./leave.ts";
import { ask, emailOf, formatFor } from "./people.ts";
import { service } from "./service.ts";

const OK = { ok: true as const };
const Result = Schema.Struct({ result: Schema.optionalKey(Row) });
const rowsOf = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value)
    ? value.filter(
        (each): each is Record<string, unknown> =>
          typeof each === "object" && each !== null
      )
    : [];
const entriesOf = (value: unknown): [string, unknown][] =>
  typeof value === "object" && value !== null ? Object.entries(value) : [];
/** Zoho's word for a request's state, or its number when it gives no word. */
const approvalOf = (value: unknown) =>
  typeof value === "number"
    ? { approval_code: value }
    : given({ approval: string(value) });

/** Every day from one to another, included, as ISO. */
const daysBetween = (from: string, to: string): string[] => {
  const days: string[] = [];
  for (
    let day = Date.parse(`${from}T00:00:00Z`);
    day <= Date.parse(`${to}T00:00:00Z`);
    day += 86_400_000
  ) {
    days.push(new Date(day).toISOString().slice(0, 10));
  }
  return days;
};

/** The person's employee record id, which some of these requests are raised with. */
const myRecord = (account: string | undefined) =>
  Effect.gen(function* record() {
    const found = yield* service.find(account);
    return yield* recordIdOf(found, yield* emailOf(account, undefined));
  });

// Working from home ---------------------------------------------------------------------------

export const listRemoteWorkLive = implement(listRemoteWork, (input) =>
  Effect.gen(function* remoteWork() {
    const format = yield* formatFor(input.account);
    const body = yield* ask({
      account: input.account,
      method: "GET",
      path: "/api/attendance/wfh/requests",
      query: {
        eDate: formatDate(input.to, format),
        isMyTeamData: input.team,
        sDate: formatDate(input.from, format),
      },
    }).pipe(service.as(Result));
    const used = string(body.result?.dateFormat) ?? format;
    const requests: RemoteWork[] = rowsOf(body.result?.requests).flatMap(
      (row) => {
        const id = idOf(row.recordId);
        const from = dayOf(row.fromDate, used);
        const to = dayOf(row.toDate, used);
        if (id === undefined || from === undefined || to === undefined) {
          return [];
        }
        const who = idOf(row.erecno);
        const name = string(row.employeeName);
        return [
          {
            from,
            id,
            to,
            ...approvalOf(row.approvalStatus),
            ...given({
              description: string(row.description),
              employee:
                who === undefined || name === undefined
                  ? undefined
                  : { id: who, name },
            }),
          },
        ];
      }
    );
    return { requests };
  })
);

export const createRemoteWorkLive = implement(createRemoteWork, (input) =>
  Effect.gen(function* askRemote() {
    const format = yield* formatFor(input.account);
    return yield* ask({
      account: input.account,
      form: {
        description: input.description,
        eDate: formatDate(input.to, format),
        sDate: formatDate(input.from, format),
        wfhReason: input.reason,
      },
      method: "POST",
      path: "/api/attendance/wfh/request",
    }).pipe(Effect.as(OK));
  })
);

export const cancelRemoteWorkLive = implement(cancelRemoteWork, (input) =>
  ask({
    account: input.account,
    form: { reason: input.reason, recordId: input.id },
    method: "PATCH",
    path: "/api/attendance/wfh/request",
  }).pipe(Effect.as(OK))
);

// On duty ---------------------------------------------------------------------------------------

export const listOnDutyTypesLive = implement(listOnDutyTypes, (input) =>
  ask({
    account: input.account,
    method: "GET",
    path: "/people/api/attendance/getAllODTypes",
  }).pipe(
    service.as(Result),
    Effect.map(({ result }) => ({
      half_days: at(result, "isOnDutyHalfDayEnabled") === true,
      hours: at(result, "isOnDutyHoursEnabled") === true,
      quarter_days: at(result, "isOnDutyQuatDayEnabled") === true,
      types: entriesOf(at(result, "odTypes")).flatMap(([id, name]) => {
        const known = idOf(id);
        const called = string(name);
        return known === undefined || called === undefined
          ? []
          : [{ id: known, name: called }];
      }),
      whole_days: at(result, "isOnDutyFullDayEnabled") !== false,
    }))
  )
);

const startIndex = (offset: number | undefined) =>
  offset === undefined ? undefined : String(offset);

export const listOnDutyLive = implement(listOnDuty, (input) =>
  Effect.gen(function* onDuty() {
    const format = yield* formatFor(input.account);
    const body = yield* ask({
      account: input.account,
      method: "GET",
      path: "/people/api/attendance/getMyODRequest",
      query: {
        eDate: formatDate(input.to, format),
        sDate: formatDate(input.from, format),
        startIndex: startIndex(input.offset),
      },
    }).pipe(service.as(Result));
    const used = string(body.result?.dateFormat) ?? format;
    const requests: OnDuty[] = rowsOf(body.result?.list).flatMap((row) => {
      const id = idOf(row.recordId);
      const form = idOf(row.formId);
      const from = dayOf(row.startDate, used);
      const to = dayOf(row.endDate, used);
      if (
        id === undefined ||
        form === undefined ||
        from === undefined ||
        to === undefined
      ) {
        return [];
      }
      // unit 1 is by the hour; totalHrsTaken is then minutes, as Zoho counts permissions.
      const byHour = numberOf(row.unit) === 1;
      const minutes = numberOf(row.totalHrsTaken);
      return [
        {
          form_id: form,
          from,
          id,
          to,
          ...given({
            approval: string(row.approvalStatus),
            days: byHour ? undefined : numberOf(row.totalDaysTaken),
            hours:
              byHour && minutes !== undefined
                ? Math.round((minutes / 60) * 100) / 100
                : undefined,
            type: string(row.type),
          }),
        },
      ];
    });
    return { requests };
  })
);

const PART = { half: 1, quarter: 2, whole: 0 } as const;
const SESSION = { first: 1, second: 2 } as const;

export const createOnDutyLive = implement(createOnDuty, (input) =>
  Effect.gen(function* askOnDuty() {
    const format = yield* formatFor(input.account);
    const byHour = input.start !== undefined && input.end !== undefined;
    const each = byHour
      ? {
          ftime: minutesOf(input.start ?? ""),
          ttime: minutesOf(input.end ?? ""),
        }
      : {
          dayTaken: PART[input.part ?? "whole"],
          ...(input.half === undefined ? {} : { session: SESSION[input.half] }),
        };
    return yield* ask({
      account: input.account,
      method: "POST",
      path: "/people/api/attendance/addOnDuty",
      query: {
        dataObj: JSON.stringify(
          Object.fromEntries(
            daysBetween(input.from, input.to).map((day) => [
              formatDate(day, format),
              each,
            ])
          )
        ),
        endDate: formatDate(input.to, format),
        odType: input.type_id,
        startDate: formatDate(input.from, format),
        type: "addData",
        unit: byHour ? "1" : "0",
      },
    }).pipe(Effect.as(OK));
  })
);

export const cancelOnDutyLive = implement(cancelOnDuty, (input) =>
  ask({
    account: input.account,
    method: "POST",
    path: "/people/api/attendance/cancelOD",
    query: { formId: input.form_id, ODId: input.id },
  }).pipe(Effect.as(OK))
);

// Hourly permission -----------------------------------------------------------------------------

export const listPermissionTypesLive = implement(listPermissionTypes, (input) =>
  ask({
    account: input.account,
    method: "GET",
    // Zoho's page names getPermissionApprovals in its address and this one in its answer's uri.
    path: "/people/api/attendance/getApplicablePermForUser",
  }).pipe(
    service.as(Result),
    Effect.map(({ result }) => {
      const applicable = at(result, "isApplicable");
      return {
        types: entriesOf(at(result, "allPermissionList")).flatMap(
          ([id, name]) => {
            const known = idOf(id);
            const called = string(name);
            if (known === undefined || called === undefined) {
              return [];
            }
            const rule = at(applicable, id);
            const seconds = numberOf(at(rule, "allowedTimeInSecs"));
            return [
              {
                applicable: rule !== undefined,
                id: known,
                name: called,
                ...given({
                  allowed_hours:
                    seconds === undefined
                      ? undefined
                      : Math.round((seconds / 3600) * 100) / 100,
                  most_times: numberOf(at(rule, "maxAllowedInstance")),
                }),
              },
            ];
          }
        ),
      };
    })
  )
);

export const listPermissionsLive = implement(listPermissions, (input) =>
  Effect.gen(function* permissions() {
    const format = yield* formatFor(input.account);
    const body = yield* ask({
      account: input.account,
      method: "GET",
      path: "/people/api/attendance/getPermissionRequests",
      query: {
        eDate: formatDate(input.to, format),
        sDate: formatDate(input.from, format),
        startIndex: startIndex(input.offset),
      },
    }).pipe(service.as(Result));
    const used = string(body.result?.dateFormat) ?? format;
    const requests: Permission[] = rowsOf(body.result?.list).flatMap((row) => {
      const id = idOf(row.recordId);
      const form = idOf(row.formId);
      const date = dayOf(row.date, used);
      if (id === undefined || form === undefined || date === undefined) {
        return [];
      }
      return [
        {
          date,
          form_id: form,
          id,
          ...given({
            approval: string(row.approvalStatus),
            from: clockOfMinutes(row.fromTimeInMins),
            to: clockOfMinutes(row.toTimeInMins),
            type_id: idOf(row.permissionId),
          }),
        },
      ];
    });
    return { requests };
  })
);

export const createPermissionLive = implement(createPermission, (input) =>
  Effect.gen(function* askPermission() {
    const format = yield* formatFor(input.account);
    const erecno = yield* myRecord(input.account);
    return yield* ask({
      account: input.account,
      method: "POST",
      path: "/people/api/attendance/applyPermission",
      query: {
        input: JSON.stringify(
          given({
            date: formatDate(input.date, format),
            erecno,
            fromTime: minutesOf(input.from),
            permissionId: input.type_id,
            reason: input.reason,
            toTime: minutesOf(input.to),
          })
        ),
      },
    }).pipe(Effect.as(OK));
  })
);

export const cancelPermissionLive = implement(cancelPermission, (input) =>
  ask({
    account: input.account,
    method: "POST",
    path: "/people/api/attendance/cancelPermission",
    query: { formId: input.form_id, recordId: input.id },
  }).pipe(Effect.as(OK))
);

// Compensatory off and leave grants ---------------------------------------------------------------

const STATUSES = {
  all: "ALL",
  approved: "APPROVED",
  cancelled: "CANCELLED",
  pending: "PENDING",
  rejected: "REJECTED",
} as const;

export const listCompOffLive = implement(listCompOff, (input) =>
  Effect.gen(function* compOff() {
    const format = yield* formatFor(input.account);
    const limit = input.limit ?? 200;
    const body = yield* ask({
      account: input.account,
      method: "GET",
      path: "/api/v3/leave-tracker/compensatory",
      query: {
        approval_status:
          input.status === undefined ? undefined : STATUSES[input.status],
        data_select: "MINE",
        from_date:
          input.from === undefined ? undefined : formatDate(input.from, format),
        limit,
        // Zoho's compensatory list counts from 0.
        offset: input.offset,
        to_date:
          input.to === undefined ? undefined : formatDate(input.to, format),
      },
    }).pipe(service.as(Listed));
    const rows = body.data ?? [];
    const requests: CompOff[] = rows.flatMap((row) => {
      const id = idOf(row.compensatory_id);
      const worked = dayOf(at(row.worked_day, "worked_date"), format);
      if (id === undefined || worked === undefined) {
        return [];
      }
      const balance = at(row.leave_avail_info, "leave_balance");
      return [
        {
          id,
          worked,
          ...given({
            approval: string(row.approval_status),
            balance:
              typeof balance === "number" ? String(balance) : string(balance),
            expires: dayOf(row.expiry_date, format),
            reason: string(row.reason),
            state: string(row.record_status),
            unit: string(row.unit),
          }),
        },
      ];
    });
    return { more: body.is_next_available ?? rows.length === limit, requests };
  })
);

const DURATION = {
  half: "HALF_DAY",
  quarter: "QUARTER_DAY",
  whole: "FULL_DAY",
} as const;
const asClock = (hours: number) => {
  const minutes = Math.round(hours * 60);
  return (
    clockOfMinutes(minutes) ??
    `${String(Math.floor(minutes / 60))}:${String(minutes % 60).padStart(2, "0")}`
  );
};

export const createCompOffLive = implement(createCompOff, (input) =>
  Effect.gen(function* askCompOff() {
    const format = yield* formatFor(input.account);
    const erecno = yield* myRecord(input.account);
    const body = yield* ask({
      account: input.account,
      form: {
        duration:
          input.hours === undefined
            ? DURATION[input.part ?? "whole"]
            : asClock(input.hours),
        employee_zoho_id: erecno,
        expiry_date:
          input.expires === undefined
            ? undefined
            : formatDate(input.expires, format),
        reason: input.reason,
        unit: input.hours === undefined ? "Days" : "Hours",
        worked_date: formatDate(input.worked, format),
        worked_time_from: input.worked_from,
        worked_time_to: input.worked_to,
      },
      method: "POST",
      path: "/api/v3/leave-tracker/compensatory",
    }).pipe(service.as(Schema.Struct({ data: Row })));
    const id = idOf(body.data.compensatory_id);
    return id === undefined
      ? yield* unexpected(
          "Zoho said the compensatory off was asked for but gave no id"
        )
      : { id };
  })
);

export const cancelCompOffLive = implement(cancelCompOff, (input) =>
  ask({
    account: input.account,
    method: "PATCH",
    params: { id: input.id },
    path: `/api/v3/leave-tracker/compensatory/{id}`,
  }).pipe(Effect.as(OK))
);

export const listGrantsLive = implement(listGrants, (input) =>
  Effect.gen(function* grants() {
    const format = yield* formatFor(input.account);
    const limit = input.limit ?? 200;
    const body = yield* ask({
      account: input.account,
      method: "GET",
      path: "/api/v3/leave-tracker/grant",
      query: {
        approval_status:
          input.status === undefined ? undefined : STATUSES[input.status],
        data_select: "MINE",
        from_date:
          input.from === undefined ? undefined : formatDate(input.from, format),
        limit,
        // Zoho's grant list counts from 1.
        offset: (input.offset ?? 0) + 1,
        to_date:
          input.to === undefined ? undefined : formatDate(input.to, format),
      },
    }).pipe(service.as(Listed));
    const rows = body.data ?? [];
    const found: Grant[] = rows.flatMap((row) => {
      const id = idOf(row.grant_id);
      const count = numberOf(row.grant_count);
      const typeId = idOf(at(row.leave_type, "id"));
      const typeName = string(at(row.leave_type, "name"));
      if (
        id === undefined ||
        count === undefined ||
        typeId === undefined ||
        typeName === undefined
      ) {
        return [];
      }
      return [
        {
          count,
          id,
          type: { id: typeId, name: typeName },
          ...given({
            approval: string(row.approval_status),
            effective: dayOf(row.effective_from_date, format),
            reason: string(row.reason),
          }),
        },
      ];
    });
    return {
      grants: found,
      more: body.is_next_available ?? rows.length === limit,
    };
  })
);

export const createGrantLive = implement(createGrant, (input) =>
  Effect.gen(function* askGrant() {
    const format = yield* formatFor(input.account);
    const erecno = yield* myRecord(input.account);
    const body = yield* ask({
      account: input.account,
      form: {
        effective_from_date: formatDate(input.effective, format),
        employee_zoho_id: erecno,
        grant_count: input.count,
        leave_type_id: input.type_id,
        reason: input.reason,
      },
      method: "POST",
      path: "/api/v3/leave-tracker/grant",
    }).pipe(service.as(Schema.Struct({ data: Row })));
    const id = idOf(body.data.id);
    return id === undefined
      ? yield* unexpected("Zoho said the grant was asked for but gave no id")
      : { id };
  })
);

export const cancelGrantLive = implement(cancelGrant, (input) =>
  ask({
    account: input.account,
    method: "PATCH",
    params: { id: input.id },
    path: `/api/v3/leave-tracker/grant/{id}`,
  }).pipe(Effect.as(OK))
);
