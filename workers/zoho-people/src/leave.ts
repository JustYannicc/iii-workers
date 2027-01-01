// Leave, holidays and employee records. Leave and holidays are on Zoho's newer API, which takes
// and gives dates in the organisation's format; a balance needs the employee's record id, which
// only the employee form gives.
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
} from "./answers.ts";
import {
  getEmployee,
  leaveBalance,
  listHolidays,
  listLeave,
} from "./contracts/leave.ts";
import type { Balance, Holiday, Leave } from "./contracts/leave.ts";
import { clockOf, dayOf, formatDate } from "./dates.ts";
import { employeeOf, recordIdOf, typeOf } from "./employees.ts";
import { ask, emailOf, formatFor } from "./people.ts";
import { service } from "./service.ts";

/** An object's fields as pairs; none for anything else. */
const entriesOf = (value: unknown): [string, unknown][] =>
  typeof value === "object" && value !== null ? Object.entries(value) : [];

export const getEmployeeLive = implement(getEmployee, (input) =>
  emailOf(input.account, input.employee).pipe(
    Effect.flatMap((email) => employeeOf(input.account, email))
  )
);

export const leaveBalanceLive = implement(leaveBalance, (input) =>
  Effect.gen(function* balance() {
    const log = yield* EvlogLogger;
    const format = yield* formatFor(input.account);
    const email = yield* emailOf(input.account, input.employee);
    const id = yield* recordIdOf(yield* service.find(input.account), email);
    log.set({ "zoho-people": { employee: id } });
    const body = yield* ask({
      account: input.account,
      method: "GET",
      path: "/people/api/v2/leavetracker/reports/user",
      query: {
        employee: id,
        to:
          input.until === undefined
            ? undefined
            : formatDate(input.until, format),
      },
    }).pipe(
      service.as(
        Schema.Struct({ leavetypes: Schema.optionalKey(Schema.Array(Row)) })
      )
    );
    const rows = body.leavetypes ?? [];
    const balances: Balance[] = rows.flatMap((row) => {
      const type = typeOf(row);
      const available = numberOf(row.available);
      return type === undefined || available === undefined
        ? []
        : [{ available, booked: Math.abs(numberOf(row.taken) ?? 0), type }];
    });
    return { balances, ...leftOut(rows.length - balances.length) };
  })
);

// Zoho's newer lists count from 1; ours, like everyone's, skip a number of rows.
const page = (offset: number | undefined, limit: number | undefined) => ({
  limit: limit ?? 200,
  offset: (offset ?? 0) + 1,
});
const STATUSES = {
  all: "ALL",
  approved: "APPROVED",
  cancelled: "CANCELLED",
  pending: "PENDING",
  rejected: "REJECTED",
} as const;
const SELECT = {
  all: "ALL",
  "direct-reportees": "DIRECT_SUBORDINATES",
  mine: "MINE",
  reportees: "SUBORDINATES",
} as const;

export const listLeaveLive = implement(listLeave, (input) =>
  Effect.gen(function* leave() {
    const log = yield* EvlogLogger;
    const format = yield* formatFor(input.account);
    const { limit, offset } = page(input.offset, input.limit);
    const body = yield* ask({
      account: input.account,
      method: "GET",
      path: "/api/v3/leave-tracker/leaves",
      query: {
        approval_status:
          input.status === undefined ? undefined : STATUSES[input.status],
        data_select: SELECT[input.whose ?? "mine"],
        from_date: formatDate(input.from, format),
        leave_type_ids:
          input.type_id === undefined
            ? undefined
            : JSON.stringify([input.type_id]),
        limit,
        offset,
        to_date: formatDate(input.to, format),
      },
    }).pipe(service.as(Listed));
    const rows = body.data ?? [];
    let missedDays = 0;
    const requests: Leave[] = rows.flatMap((row) => {
      const id = idOf(row.leave_id);
      const type = typeOf(row.leave_type);
      const from = dayOf(row.from_date, format);
      const to = dayOf(row.to_date, format);
      const who = idOf(at(row.employee, "zoho_id"));
      if (
        id === undefined ||
        type === undefined ||
        from === undefined ||
        to === undefined ||
        who === undefined
      ) {
        return [];
      }
      const dates = entriesOf(row.days);
      const days = dates.flatMap(([date, day]) => {
        const iso = dayOf(date, format);
        const count = numberOf(at(day, "leave_count"));
        return iso === undefined || count === undefined
          ? []
          : [
              {
                count,
                date: iso,
                ...given({
                  end: clockOf(at(day, "end_time")),
                  start: clockOf(at(day, "start_time")),
                }),
              },
            ];
      });
      missedDays += dates.length - days.length;
      return [
        {
          days,
          employee: {
            id: who,
            ...given({ name: string(at(row.employee, "name")) }),
          },
          from,
          id,
          to,
          type,
          ...given({
            requested: dayOf(row.date_of_request, format),
            status: string(row.approval_status),
          }),
        },
      ];
    });
    log.set({ "zoho-people": { dropped: rows.length - requests.length } });
    return {
      ...leftOut(rows.length - requests.length + missedDays),
      leave: requests,
      more: rows.length === limit,
    };
  })
);

export const listHolidaysLive = implement(listHolidays, (input) =>
  Effect.gen(function* holidays() {
    const log = yield* EvlogLogger;
    const format = yield* formatFor(input.account);
    const { limit, offset } = page(input.offset, input.limit);
    const body = yield* ask({
      account: input.account,
      method: "GET",
      path: "/api/v3/leave-tracker/holidays",
      query: {
        from_date: formatDate(input.from, format),
        limit,
        offset,
        to_date: formatDate(input.to, format),
      },
    }).pipe(service.as(Listed));
    const rows = body.data ?? [];
    let missedDays = 0;
    const found: Holiday[] = rows.flatMap((row) => {
      const id = idOf(row.holiday_id);
      const name = string(row.holiday_name);
      const from = dayOf(row.from_date, format);
      const to = dayOf(row.to_date, format);
      if (
        id === undefined ||
        name === undefined ||
        from === undefined ||
        to === undefined
      ) {
        return [];
      }
      const dates = entriesOf(row.days);
      const days = dates.flatMap(([date, day]) => {
        const iso = dayOf(date, format);
        const count = numberOf(at(day, "holiday_count"));
        return iso === undefined || count === undefined
          ? []
          : [{ count, date: iso }];
      });
      missedDays += dates.length - days.length;
      return [
        {
          days,
          from,
          id,
          name,
          restricted: Number(row.is_restricted_holiday ?? 0) === 1,
          to,
          ...given({ description: string(row.description) }),
        },
      ];
    });
    log.set({ "zoho-people": { dropped: rows.length - found.length } });
    return {
      ...leftOut(rows.length - found.length + missedDays),
      holidays: found,
      more: rows.length === limit,
    };
  })
);
