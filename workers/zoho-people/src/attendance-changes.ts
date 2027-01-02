// Changing attendance: each runs only once the person approved exactly that call, and a change to
// an entry or its deletion only while it is the one they read. Entries, by id, are on Zoho's newer
// API, which speaks the organisation's date format both ways.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import type { ApprovalSpec, PersonApproved } from "person-approval";
import { requirePersonApproval } from "person-approval";

import { given, PERMISSION_CODES, string } from "./answers.ts";
import {
  addAttendance,
  checkIn,
  checkOut,
  deleteAttendance,
  regularize,
  updateAttendance,
} from "./contracts/attendance-changes.ts";
import { formatDate, minutesOf } from "./dates.ts";
import { isEntry } from "./held.ts";
import { pressCheck } from "./pages.ts";
import { ask, emailOf, formatFor } from "./people.ts";
import { service } from "./service.ts";
import { ServiceRefused } from "./shapes.ts";

/** How our requests write a date and time where Zoho takes the format's name beside it. */
const STAMP = "yyyy-MM-dd HH:mm:ss";

// Zoho refuses some roles their own check-in through the API (permission denied: a 403, or one of
// its permission codes inside a 200); the web app's button still works for them.
const refusedForRole = (failure: ServiceRefused) =>
  failure.status === 403 ||
  (failure.code !== undefined && PERMISSION_CODES.has(failure.code));

const punch =
  (direction: "in" | "out", proof: PersonApproved<ApprovalSpec>) =>
  (input: { account?: string; note?: string }) =>
    Effect.gen(function* check() {
      const log = yield* EvlogLogger;
      return yield* ask({
        account: input.account,
        form: { description: input.note },
        method: "POST",
        params: { direction },
        path: `/api/v3/attendance/entries/{direction}`,
      }).pipe(
        Effect.as({ ok: true as const }),
        Effect.catchIf(
          (failure) =>
            failure instanceof ServiceRefused && refusedForRole(failure),
          () =>
            Effect.gen(function* viaPage() {
              log.set({ "zoho-people": { route: "browser" } });
              const pressed = yield* pressCheck(
                input.account,
                direction,
                proof
              );
              // The button takes no note: the answer says that one was left out.
              return input.note === undefined
                ? pressed
                : { ...pressed, note_left_out: true };
            })
        )
      );
    });

export const checkInLive = implement(checkIn, (input) =>
  Effect.gen(function* comeIn() {
    const proof = yield* requirePersonApproval(checkIn);
    return yield* punch("in", proof)(input);
  })
);
export const checkOutLive = implement(checkOut, (input) =>
  Effect.gen(function* leave() {
    const proof = yield* requirePersonApproval(checkOut);
    return yield* punch("out", proof)(input);
  })
);

const AddAnswer = Schema.Struct({
  data: Schema.Struct({
    skipped_empolyee_info: Schema.optionalKey(Schema.Array(Schema.Unknown)),
    success_count: Schema.Int,
  }),
});

const stamp = (local: string) => formatDate(local, STAMP);

export const addAttendanceLive = implement(addAttendance, (input) =>
  Effect.gen(function* addEntry() {
    yield* requirePersonApproval(addAttendance);
    const email = yield* emailOf(input.account, input.employee);
    const body = yield* ask({
      account: input.account,
      form: {
        datetime_format: STAMP,
        entries_timezone: input.time_zone,
        punch_details: JSON.stringify([
          given({
            employee_mail_id: email,
            punch_in: stamp(input.check_in),
            punch_out:
              input.check_out === undefined
                ? undefined
                : stamp(input.check_out),
          }),
        ]),
      },
      method: "POST",
      path: "/api/v3/attendance/entries",
    }).pipe(service.as(AddAnswer));
    return {
      added: body.data.success_count,
      skipped: (body.data.skipped_empolyee_info ?? []).map(
        (each) => string(each) ?? JSON.stringify(each)
      ),
    };
  })
);

// Zoho wants a changed entry's times in the organisation's date format, with the time after it.
const orgStamp = (local: string, format: string) =>
  formatDate(local, `${format} HH:mm:ss`);

export const updateAttendanceLive = implement(updateAttendance, (input) =>
  Effect.gen(function* updateEntry() {
    yield* requirePersonApproval(updateAttendance);
    const format = yield* formatFor(input.account);
    const before = yield* isEntry(input);
    // Both times go out, one the call leaves out as it was: Zoho's page does not say that it keeps it.
    // The notes cannot, since Zoho gives none back.
    // https://www.zoho.com/people/api/v3/attendance/entries-edit.html
    const sent = (time: string | undefined) =>
      time === undefined ? undefined : orgStamp(time, format);
    yield* ask({
      account: input.account,
      form: {
        date: formatDate(input.date, format),
        punch_in: sent(input.check_in ?? before.check_in),
        punch_in_note: input.check_in_note,
        punch_out: sent(input.check_out ?? before.check_out),
        punch_out_note: input.check_out_note,
      },
      method: "PUT",
      params: { id: input.id },
      path: `/api/v3/attendance/entries/{id}`,
    });
    return { before: given(before), ok: true as const };
  })
);

export const deleteAttendanceLive = implement(deleteAttendance, (input) =>
  Effect.gen(function* deleteEntry() {
    yield* requirePersonApproval(deleteAttendance);
    const format = yield* formatFor(input.account);
    const before = yield* isEntry(input);
    yield* ask({
      account: input.account,
      method: "DELETE",
      params: { id: input.id },
      path: `/api/v3/attendance/entries/{id}`,
      query: { date: formatDate(input.date, format) },
    });
    return { before: given(before), ok: true as const };
  })
);

export const regularizeLive = implement(regularize, (input) =>
  Effect.gen(function* regularizeDay() {
    yield* requirePersonApproval(regularize);
    const format = yield* formatFor(input.account);
    const day = formatDate(input.date, format);
    const reason =
      input.reason === undefined && input.description === undefined
        ? {}
        : {
            reasonanddesc: given({
              desc: input.description,
              reason: input.reason,
            }),
          };
    return yield* ask({
      account: input.account,
      method: "POST",
      path: "/people/api/attendance/addRegularization",
      query: {
        data: JSON.stringify({
          [day]: {
            ftime: minutesOf(input.check_in),
            ttime: minutesOf(input.check_out),
            ...reason,
          },
        }),
        endDate: day,
        startDate: day,
        type: "addData",
      },
    }).pipe(Effect.as({ ok: true as const }));
  })
);
