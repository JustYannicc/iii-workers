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
  leftOut,
  numberOf,
  string,
} from "./answers.ts";
import {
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
import { clockOfMinutes, dayOf, formatDate } from "./dates.ts";
import { ask, formatFor } from "./people.ts";
import { service } from "./service.ts";

const Result = Schema.Struct({ result: Schema.optionalKey(Row) });
const rowsOf = (value: unknown) => {
  const raw: readonly unknown[] = Array.isArray(value) ? value : [];
  return {
    count: raw.length,
    rows: raw.filter(
      (each): each is Record<string, unknown> =>
        typeof each === "object" && each !== null
    ),
  };
};
const entriesOf = (value: unknown): [string, unknown][] =>
  typeof value === "object" && value !== null ? Object.entries(value) : [];
/** Zoho's word for a request's state, or its number when it gives no word. */
const approvalOf = (value: unknown) =>
  typeof value === "number"
    ? { approval_code: value }
    : given({ approval: string(value) });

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
    const { count, rows } = rowsOf(body.result?.requests);
    const requests: RemoteWork[] = rows.flatMap((row) => {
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
    });
    return { requests, ...leftOut(count - requests.length) };
  })
);

// On duty ---------------------------------------------------------------------------------------

export const onDutyTypes = (account: string | undefined) =>
  ask({
    account,
    method: "GET",
    path: "/people/api/attendance/getAllODTypes",
  }).pipe(
    service.as(Result),
    Effect.map(({ result }) => {
      const rows = entriesOf(at(result, "odTypes"));
      const types = rows.flatMap(([id, name]) => {
        const known = idOf(id);
        const called = string(name);
        return known === undefined || called === undefined
          ? []
          : [{ id: known, name: called }];
      });
      return {
        types,
        ...leftOut(rows.length - types.length),
        half_days: at(result, "isOnDutyHalfDayEnabled") === true,
        hours: at(result, "isOnDutyHoursEnabled") === true,
        quarter_days: at(result, "isOnDutyQuatDayEnabled") === true,
        whole_days: at(result, "isOnDutyFullDayEnabled") !== false,
      };
    })
  );

export const listOnDutyTypesLive = implement(listOnDutyTypes, (input) =>
  onDutyTypes(input.account)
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
    const { count, rows } = rowsOf(body.result?.list);
    const requests: OnDuty[] = rows.flatMap((row) => {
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
    return { requests, ...leftOut(count - requests.length) };
  })
);

// Hourly permission -----------------------------------------------------------------------------

export const permissionTypes = (account: string | undefined) =>
  ask({
    account,
    method: "GET",
    // Zoho's page names getPermissionApprovals in its address and this one in its answer's uri.
    path: "/people/api/attendance/getApplicablePermForUser",
  }).pipe(
    service.as(Result),
    Effect.map(({ result }) => {
      const applicable = at(result, "isApplicable");
      const rows = entriesOf(at(result, "allPermissionList"));
      const types = rows.flatMap(([id, name]) => {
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
      });
      return { types, ...leftOut(rows.length - types.length) };
    })
  );

export const listPermissionTypesLive = implement(listPermissionTypes, (input) =>
  permissionTypes(input.account)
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
    const { count, rows } = rowsOf(body.result?.list);
    const requests: Permission[] = rows.flatMap((row) => {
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
    return { requests, ...leftOut(count - requests.length) };
  })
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
    return {
      ...leftOut(rows.length - requests.length),
      more: body.is_next_available ?? rows.length === limit,
      requests,
    };
  })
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
      ...leftOut(rows.length - found.length),
      more: body.is_next_available ?? rows.length === limit,
    };
  })
);
