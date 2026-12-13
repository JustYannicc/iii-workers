import type { Account } from "connect/contracts";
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
  numberOf,
  string,
  unexpected,
} from "./answers.ts";
import {
  cancelLeave,
  createLeave,
  getEmployee,
  leaveBalance,
  listHolidays,
  listLeave,
} from "./contracts/leave.ts";
import type {
  Balance,
  Employee,
  Holiday,
  Leave,
  LeaveType,
} from "./contracts/leave.ts";
import { clockOf, dayOf, formatDate } from "./dates.ts";
import { ask, emailOf, formatFor } from "./people.ts";
import { service } from "./service.ts";

/** An object's fields as pairs; none for anything else. */
const entriesOf = (value: unknown): [string, unknown][] =>
  typeof value === "object" && value !== null ? Object.entries(value) : [];

const typeOf = (value: unknown): LeaveType | undefined => {
  const id = idOf(at(value, "id") ?? at(value, "leavetypeID"));
  const name = string(at(value, "name") ?? at(value, "leavetypeName"));
  if (id === undefined || name === undefined) {
    return undefined;
  }
  const unit = string(at(value, "unit"))?.toLowerCase() ?? "days";
  return {
    id,
    name,
    paid: string(at(value, "type"))?.toLowerCase() !== "unpaid",
    unit: unit.startsWith("hour") ? "hours" : "days",
  };
};

/** One employee's record, found by email in the employee form. */
const employeeOf = Effect.fn("zoho-people.employeeOf")(function* employeeOf(
  account: string | undefined,
  email: string
) {
  const body = yield* ask({
    account,
    method: "GET",
    path: "/people/api/forms/employee/getRecords",
    query: { searchColumn: "EMPLOYEEMAILALIAS", searchValue: email },
  }).pipe(
    service.as(
      Schema.Struct({
        response: Schema.Struct({
          result: Schema.optionalKey(
            Schema.Array(Schema.Record(Schema.String, Schema.Array(Row)))
          ),
        }),
      })
    )
  );
  const [first] = body.response.result ?? [];
  const [[key, records] = []] = Object.entries(first ?? {});
  const record = records?.[0];
  const id = idOf(record?.Zoho_ID) ?? key;
  if (record === undefined || id === undefined) {
    return yield* unexpected(
      `Zoho People has no employee with the email ${email}`
    );
  }
  const employee: Employee = {
    email: string(record.EmailID) ?? email,
    id,
    ...given({
      department: string(record.Department),
      designation: string(record.Designation),
      employee_id: string(record.EmployeeID),
      first_name: string(record.FirstName),
      last_name: string(record.LastName),
      location: string(record.LocationName),
      reporting_to: string(record.Reporting_To),
      status: string(record.Employeestatus),
    }),
  };
  return employee;
});

// An employee's record id never changes, and finding it costs a call against Zoho's per-minute
// limits, so a balance looks it up once per account and email while the worker runs.
const MOST_KEPT = 256;
const recordIds = new Map<string, string>();
export const recordIdOf = (account: Account, email: string) => {
  // The account as connect resolved it, and its data centre: a name reused for another
  // organisation, or a changed default, is another key.
  const key = `${account.account} ${account.site ?? ""} ${email.toLowerCase()}`;
  const kept = recordIds.get(key);
  return kept === undefined
    ? employeeOf(account.account, email).pipe(
        Effect.tap((found) =>
          Effect.sync(() => {
            if (recordIds.size >= MOST_KEPT) {
              recordIds.clear();
            }
            recordIds.set(key, found.id);
          })
        ),
        Effect.map((found) => found.id)
      )
    : Effect.succeed(kept);
};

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
    const balances: Balance[] = (body.leavetypes ?? []).flatMap((row) => {
      const type = typeOf(row);
      const available = numberOf(row.available);
      return type === undefined || available === undefined
        ? []
        : [{ available, booked: Math.abs(numberOf(row.taken) ?? 0), type }];
    });
    return { balances };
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
      const days = entriesOf(row.days).flatMap(([date, day]) => {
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
    return { leave: requests, more: rows.length === limit };
  })
);

const HALF = { first: 1, second: 2 } as const;

export const createLeaveLive = implement(createLeave, (input) =>
  Effect.gen(function* applyLeave() {
    const format = yield* formatFor(input.account);
    const email = yield* emailOf(input.account, input.employee);
    const days =
      input.days === undefined
        ? undefined
        : JSON.stringify(
            Object.fromEntries(
              input.days.map((day) => [
                formatDate(day.date, format),
                given({
                  end_time: day.end,
                  leave_count:
                    day.count ?? (day.half === undefined ? undefined : 0.5),
                  session: day.half === undefined ? undefined : HALF[day.half],
                  start_time: day.start,
                }),
              ])
            )
          );
    const body = yield* ask({
      account: input.account,
      form: {
        days,
        employee_email_id: email,
        from_date: formatDate(input.from, format),
        leave_type_id: input.type_id,
        reason: input.reason,
        to_date: formatDate(input.to, format),
        unit: input.unit === "hours" ? "Hours" : "Days",
      },
      method: "POST",
      path: "/api/v3/leave-tracker/leaves",
    }).pipe(
      service.as(Schema.Struct({ data: Schema.Struct({ id: Schema.Unknown }) }))
    );
    const id = idOf(body.data.id);
    if (id === undefined) {
      return yield* unexpected("Zoho said the leave was added but gave no id");
    }
    return { id };
  })
);

export const cancelLeaveLive = implement(cancelLeave, (input) =>
  ask({
    account: input.account,
    form: { reason: input.reason },
    method: "PATCH",
    params: { id: input.id },
    path: `/api/v3/leave-tracker/leaves/{id}`,
  }).pipe(Effect.as({ id: input.id }))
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
      const days = entriesOf(row.days).flatMap(([date, day]) => {
        const iso = dayOf(date, format);
        const count = numberOf(at(day, "holiday_count"));
        return iso === undefined || count === undefined
          ? []
          : [{ count, date: iso }];
      });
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
    return { holidays: found, more: rows.length === limit };
  })
);
