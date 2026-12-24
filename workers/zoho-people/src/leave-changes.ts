// Applying for leave and cancelling it, once the person approved exactly that call, on Zoho's newer
// API, in the organisation's date format.
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import { given, idOf, unexpected } from "./answers.ts";
import { cancelLeave, createLeave } from "./contracts/leave-changes.ts";
import { formatDate } from "./dates.ts";
import { isLeave, isLeaveType } from "./held.ts";
import { ask, emailOf, formatFor } from "./people.ts";
import { service } from "./service.ts";

const HALF = { first: 1, second: 2 } as const;

export const createLeaveLive = implement(createLeave, (input) =>
  Effect.gen(function* applyLeave() {
    yield* requirePersonApproval(createLeave);
    yield* isLeaveType(input);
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
  Effect.gen(function* cancelIt() {
    yield* requirePersonApproval(cancelLeave);
    yield* isLeave(input);
    yield* ask({
      account: input.account,
      form: { reason: input.reason },
      method: "PATCH",
      params: { id: input.id },
      path: `/api/v3/leave-tracker/leaves/{id}`,
    });
    return { id: input.id };
  })
);
