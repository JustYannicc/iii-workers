// Time of the person's own that they sent for approval: a change to it reaches the approver, so the
// functions that run without asking leave it alone and name the ones that ask.
import { Schema } from "effect";

import { Failure, NotTheirTime } from "../shapes.ts";

/** The functions for time that needs the person's approval: a colleague's, or already submitted. */
export const CREATE_FOR = "zoho-people::time-logs::create-for";
export const UPDATE_FOR = "zoho-people::time-logs::update-for";
/** The function that takes the timesheet itself away, submitted or not. */
export const DELETE_SHEET = "zoho-people::timesheets::delete";

const STATE = {
  approved: "is approved",
  not_said: "may be with the approver, since Zoho did not say",
  pending: "is waiting for approval",
} as const;

const INSTEAD = {
  deletion: `so nothing was deleted. Its timesheet has to go first: ${DELETE_SHEET} deletes that once the person approves the call. Then see with zoho-people::time-logs::list whether the time is still there`,
  day: `so nothing was logged on it. ${CREATE_FOR} logs time on that day, with the person's own address as employee, once the person approves the call`,
  time_log: `so nothing was changed. ${UPDATE_FOR} changes it, with the person's own address as employee, once the person approves the call; Zoho may still refuse it`,
  timer: `so the timer was left as it was. No function pauses or resumes one then: the person withdraws the timesheet in Zoho People first, or approves that ${DELETE_SHEET} deletes it`,
} as const;

/** The person's own time, but submitted already: what changes it now reaches the approver. */
export class AlreadySubmitted extends Schema.TaggedError<AlreadySubmitted>()(
  "AlreadySubmitted",
  {
    approval: Schema.Literals(["pending", "approved", "not_said"]),
    date: Schema.optionalKey(Schema.String),
    is: Schema.Literals(["day", "deletion", "time_log", "timer"]).annotate({
      description:
        "What is submitted: the day, in a timesheet over it; the time log to change; the one to delete; or the time log of a timer.",
    }),
    time_log_id: Schema.optionalKey(Schema.String),
  }
) {
  override get message() {
    const what =
      this.is === "day"
        ? `The timesheet over ${this.date}`
        : `Time log ${this.time_log_id}`;
    return `${what} in Zoho People ${STATE[this.approval]}, ${INSTEAD[this.is]}.`;
  }
}

/**
 * What a function fails with that changes the person's own time, once it read whose it is and that
 * it was not submitted.
 */
export const OwnOpenFailure = Schema.Union([
  Failure,
  NotTheirTime,
  AlreadySubmitted,
]);
