// Time of the person's own that they sent for approval: a change to it reaches the approver, so the
// functions that run without asking leave it alone and name the ones that ask.
import { Schema } from "effect";

import { Failure, NotTheirTime } from "../shapes.ts";

/** The functions for time that needs the person's approval: a colleague's, or already submitted. */
export const CREATE_FOR = "zoho-people::time-logs::create-for";
export const UPDATE_FOR = "zoho-people::time-logs::update-for";

const STATE = {
  approved: "is approved",
  not_said: "may be with the approver, since Zoho did not say",
  pending: "is waiting for approval",
} as const;

/** The person's own time, but submitted already: what changes it now reaches the approver. */
export class AlreadySubmitted extends Schema.TaggedError<AlreadySubmitted>()(
  "AlreadySubmitted",
  {
    approval: Schema.Literals(["pending", "approved", "not_said"]),
    date: Schema.optionalKey(Schema.String),
    time_log_id: Schema.optionalKey(Schema.String),
  }
) {
  override get message() {
    return this.time_log_id === undefined
      ? `The timesheet over ${this.date} in Zoho People ${STATE[this.approval]}, so no timer was started. ${CREATE_FOR} logs time on that day once the person approves the call.`
      : `Time log ${this.time_log_id} in Zoho People ${STATE[this.approval]}, so nothing was changed. ${UPDATE_FOR} changes it, with the person's own address as employee, once the person approves the call.`;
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
