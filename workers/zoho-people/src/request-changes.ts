// Raising and cancelling the requests beside leave, once the person approved exactly that call, and
// a cancel only while the request is the one they read. Work from home, on duty and permissions are
// on Zoho's older attendance API, compensatory off and leave grants on its newer leave API.
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import { Row, given, idOf, unexpected } from "./answers.ts";
import { NotWhatWasApproved } from "./contracts/asking.ts";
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
} from "./contracts/request-changes.ts";
import { clockOfMinutes, formatDate, minutesOf } from "./dates.ts";
import { myRecord } from "./employees.ts";
import {
  isCompOff,
  isGrant,
  isLeaveType,
  isOnDuty,
  isPermission,
  isRemoteWork,
} from "./held.ts";
import { ask, formatFor } from "./people.ts";
import { onDutyTypes, permissionTypes } from "./requests.ts";
import { service } from "./service.ts";

const OK = { ok: true as const };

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

/** The type of an id is one of these, called what the person read. */
const isTypeOf = (
  what: NotWhatWasApproved["what"],
  types: readonly { readonly id: string; readonly name: string }[],
  asked: { readonly type_id: string; readonly type_name: string }
) => {
  const found = types.find(({ id }) => id === asked.type_id);
  return found?.name === asked.type_name
    ? Effect.void
    : Effect.fail(
        new NotWhatWasApproved({
          reason: found === undefined ? "not_found" : "reads_otherwise",
          what,
        })
      );
};

interface Typed {
  readonly account?: string | undefined;
  readonly type_id: string;
  readonly type_name: string;
}
const isOnDutyType = (asked: Typed) =>
  onDutyTypes(asked.account).pipe(
    Effect.flatMap(({ types }) => isTypeOf("on-duty type", types, asked))
  );
const isPermissionType = (asked: Typed) =>
  permissionTypes(asked.account).pipe(
    Effect.flatMap(({ types }) => isTypeOf("permission type", types, asked))
  );

// Working from home ---------------------------------------------------------------------------

export const createRemoteWorkLive = implement(createRemoteWork, (input) =>
  Effect.gen(function* askRemote() {
    yield* requirePersonApproval(createRemoteWork);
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
  Effect.gen(function* cancelRemoteWorkHeld() {
    yield* requirePersonApproval(cancelRemoteWork);
    yield* isRemoteWork(input);
    yield* ask({
      account: input.account,
      form: { reason: input.reason, recordId: input.id },
      method: "PATCH",
      path: "/api/attendance/wfh/request",
    });
    return OK;
  })
);

const PART = { half: 1, quarter: 2, whole: 0 } as const;
const SESSION = { first: 1, second: 2 } as const;

export const createOnDutyLive = implement(createOnDuty, (input) =>
  Effect.gen(function* askOnDuty() {
    yield* requirePersonApproval(createOnDuty);
    yield* isOnDutyType(input);
    const format = yield* formatFor(input.account);
    const byHour = input.start !== undefined && input.end !== undefined;
    const each = byHour
      ? {
          ftime: minutesOf(input.start ?? ""),
          ttime: minutesOf(input.end ?? ""),
        }
      : given({
          dayTaken: PART[input.part ?? "whole"],
          session: input.half === undefined ? undefined : SESSION[input.half],
        });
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
  Effect.gen(function* cancelOnDutyHeld() {
    yield* requirePersonApproval(cancelOnDuty);
    yield* isOnDuty(input);
    yield* ask({
      account: input.account,
      method: "POST",
      path: "/people/api/attendance/cancelOD",
      query: { formId: input.form_id, ODId: input.id },
    });
    return OK;
  })
);

export const createPermissionLive = implement(createPermission, (input) =>
  Effect.gen(function* askPermission() {
    yield* requirePersonApproval(createPermission);
    yield* isPermissionType(input);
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
  Effect.gen(function* cancelPermissionHeld() {
    yield* requirePersonApproval(cancelPermission);
    yield* isPermission(input);
    yield* ask({
      account: input.account,
      method: "POST",
      path: "/people/api/attendance/cancelPermission",
      query: { formId: input.form_id, recordId: input.id },
    });
    return OK;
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
    yield* requirePersonApproval(createCompOff);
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
  Effect.gen(function* cancelCompOffHeld() {
    yield* requirePersonApproval(cancelCompOff);
    yield* isCompOff(input);
    yield* ask({
      account: input.account,
      method: "PATCH",
      params: { id: input.id },
      path: `/api/v3/leave-tracker/compensatory/{id}`,
    });
    return OK;
  })
);

export const createGrantLive = implement(createGrant, (input) =>
  Effect.gen(function* askGrant() {
    yield* requirePersonApproval(createGrant);
    yield* isLeaveType(input);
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
  Effect.gen(function* cancelGrantHeld() {
    yield* requirePersonApproval(cancelGrant);
    yield* isGrant(input);
    yield* ask({
      account: input.account,
      method: "PATCH",
      params: { id: input.id },
      path: `/api/v3/leave-tracker/grant/{id}`,
    });
    return OK;
  })
);
