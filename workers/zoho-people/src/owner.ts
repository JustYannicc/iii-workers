// Whose a time log is and whether it was submitted, read from Zoho before anything changes it. An
// id says neither, and Zoho's pages do not say that it refuses the id of somebody else's time log or
// one that is with the approver, so the worker reads the log and refuses unless Zoho says both.
import { Effect, Schema } from "effect";

import { Row, idOf, string } from "./answers.ts";
import { AlreadySubmitted } from "./contracts/submitted.ts";
import { dayOf } from "./dates.ts";
import { ask, emailOf, sameEmail } from "./people.ts";
import { service } from "./service.ts";
import { NotTheirTime } from "./shapes.ts";

const Details = Schema.Struct({
  response: Schema.Struct({ result: Schema.optionalKey(Schema.Array(Row)) }),
});

/**
 * The time log, once Zoho said it is the employee's, or without one the person's the account
 * signed in as. Anything short of that fails: an answer without the log or without its owner too.
 * https://www.zoho.com/people/api/timesheet/timelog-details.html
 */
export const timeLogOwnedBy = Effect.fn("zoho-people.timeLogOwnedBy")(
  function* timeLogOwnedBy(input: {
    readonly account: string | undefined;
    readonly employee?: string | undefined;
    readonly id: string;
  }) {
    const expected = yield* emailOf(input.account, input.employee);
    const body = yield* ask({
      account: input.account,
      method: "GET",
      path: "/people/api/timetracker/gettimelogdetails",
      query: { timelogId: input.id },
    }).pipe(service.as(Details));
    const row = body.response.result?.find(
      (each) => idOf(each.timelogId) === input.id
    );
    const owner = string(row?.employeeMailId);
    if (row === undefined || owner === undefined) {
      return yield* new NotTheirTime({
        time_log_id: input.id,
        why: "owner_not_said",
      });
    }
    if (!sameEmail(owner, expected)) {
      return yield* new NotTheirTime({
        time_log_id: input.id,
        why: input.employee === undefined ? "somebody_else" : "other_employee",
      });
    }
    return row;
  }
);

/** Zoho's words for time that is still the person's to change; its lists capitalise them. */
const OPEN: ReadonlySet<string | undefined> = new Set([
  "notsubmitted",
  "draft",
  "rejected",
]);

/** What keeps time from being changed without asking; undefined when nothing does. */
const submitted = (
  approval: string | undefined
): AlreadySubmitted["approval"] | undefined => {
  const state = approval?.trim().toLowerCase();
  if (OPEN.has(state)) {
    return undefined;
  }
  return state === "pending" || state === "approved" ? state : "not_said";
};

/** The person's own time log, once Zoho said too that it is not submitted or approved. */
export const ownOpenTimeLog = Effect.fn("zoho-people.ownOpenTimeLog")(
  function* ownOpenTimeLog(
    account: string | undefined,
    id: string,
    is: "deletion" | "time_log" | "timer" = "time_log"
  ) {
    const row = yield* timeLogOwnedBy({ account, id });
    const approval = submitted(string(row.approvalStatus));
    if (approval !== undefined) {
      return yield* new AlreadySubmitted({ approval, is, time_log_id: id });
    }
    return row;
  }
);

const ISO = "yyyy-MM-dd";
// Zoho makes a timesheet of a month at most (its error 9007), and lists 200 at once at most.
// https://www.zoho.com/people/api/timesheet/create-timesheets.html
const MONTH = 31;
const MOST = 200;
const shifted = (date: string, days: number) =>
  new Date(Date.parse(date) + days * 86_400_000).toISOString().slice(0, 10);

/**
 * Fails when a day is in a timesheet of the person's that is submitted or approved. Zoho does not
 * say whether its range takes a timesheet that only overlaps it, so a month either side is asked
 * for and the days are compared here.
 * https://www.zoho.com/people/api/timesheet/get-timesheets.html
 */
export const dayNotSubmitted = Effect.fn("zoho-people.dayNotSubmitted")(
  function* dayNotSubmitted(input: {
    readonly account: string | undefined;
    readonly date: string;
    readonly user: string;
  }) {
    const { account, date, user } = input;
    const body = yield* ask({
      account,
      method: "GET",
      path: "/people/api/timetracker/gettimesheet",
      query: {
        dateFormat: ISO,
        fromDate: shifted(date, -MONTH),
        limit: MOST,
        toDate: shifted(date, MONTH),
        user,
      },
    }).pipe(service.as(Details));
    const sheets = body.response.result ?? [];
    const states = sheets.flatMap((sheet) => {
      const from = dayOf(sheet.fromDate, ISO);
      const to = dayOf(sheet.toDate, ISO);
      if (from === undefined || to === undefined) {
        return ["not_said" as const];
      }
      return from <= date && date <= to
        ? (submitted(string(sheet.status)) ?? [])
        : [];
    });
    const [approval] =
      sheets.length < MOST ? states : [...states, "not_said" as const];
    if (approval !== undefined) {
      return yield* new AlreadySubmitted({ approval, date, is: "day" });
    }
  }
);

/** A timer made the time log, or runs on it: Zoho's type 2, made of the stretches it ran. */
export const isTimed = (row: typeof Row.Type) =>
  row.timerLog === true ||
  String(row.type) === "2" ||
  row.isCurrentlyRunning === true;

/** Fails unless it is the person's own timer, and not submitted: a time log of theirs a timer made. */
export const ownTimer = Effect.fn("zoho-people.ownTimer")(function* ownTimer(
  input: { readonly account?: string; readonly time_log_id: string },
  toResume: boolean
) {
  const row = yield* ownOpenTimeLog(input.account, input.time_log_id, "timer");
  if (!isTimed(row)) {
    return yield* new NotTheirTime({
      time_log_id: input.time_log_id,
      why: "not_a_timer",
    });
  }
  // Zoho gives isCurrentlyRunning only while the timer runs.
  if (toResume && (row.isCurrentlyRunning ?? false) !== false) {
    return yield* new NotTheirTime({
      time_log_id: input.time_log_id,
      why: "not_paused",
    });
  }
});
