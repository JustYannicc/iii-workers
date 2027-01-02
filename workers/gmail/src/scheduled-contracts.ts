/* oxlint-disable max-classes-per-file, no-redeclare -- the failures are one-line tagged classes; a schema and its type share a name. */
// Sending later. Gmail's API cannot schedule a message, so the worker keeps the draft in Gmail
// and waits itself, durably (iii-effect-workflow: the wait survives restarts), then sends the
// draft, unless it was changed since the person approved it. draft-send-contracts.ts has the
// function that schedules one.
import { AccountLabel } from "connect/contracts";
import { Id } from "connect/service";
import { RefusedBy } from "connect/tool-contract";
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";

import { WriteFailure } from "./asks.ts";
import { service } from "./service.ts";

const { Failure } = service;
const opt = Schema.optionalKey;

/** A send time that is not a time. */
export class InvalidTime extends Schema.TaggedError<InvalidTime>()(
  "InvalidTime",
  { reason: Schema.String }
) {
  override get message() {
    return `send_at is not usable: ${this.reason}`;
  }
}

/** No scheduled send or snooze has that id. */
export class ScheduleNotFound extends Schema.TaggedError<ScheduleNotFound>()(
  "ScheduleNotFound",
  { id: Schema.String }
) {
  override get message() {
    return `There is no scheduled send or snooze ${this.id}.`;
  }
}

export const Status = Schema.Literals([
  "waiting",
  "sending",
  "sent",
  "gone",
  "changed",
  "failed",
  "cancelled",
]).annotate({
  description:
    "waiting until send_at; sending: Gmail is being asked now, too late to cancel (a send still sending ten minutes after it began, left there by an outage, may be dismissed: it may have gone out); sent; gone: the draft was sent or deleted by hand before the time, so nothing was sent; changed: the draft is not the one the person approved any more, or was scheduled before the worker kept which one that was, so nothing was sent and it is still there: schedule it again; failed: it did not go out (the draft is still there, unless draft_unseen says that nobody saw it), or with may_have_gone_out nobody knows, and it is not sent again: gmail::drafts::get answers DraftNotFound if it did; cancelled.",
});

export const Scheduled = Schema.Struct({
  account: Schema.String,
  by_tools: opt(
    Schema.Boolean.annotate({
      description:
        "When failed: true when it was to go out through Google's own tools instead of Gmail's API.",
    })
  ),
  draft_id: Schema.String,
  draft_message_id: opt(
    Schema.String.annotate({
      description:
        "The draft's message the person approved; only that one is sent.",
    })
  ),
  draft_unseen: opt(
    Schema.Boolean.annotate({
      description:
        "When failed by_tools: true when the draft could not be looked at in the last try, was not found, or the send was cut short, so it may be gone. Always true with the failure NotBegun.",
    })
  ),
  failure: opt(
    Schema.String.annotate({
      description:
        "When failed: the failure's tag, such as ServiceRefused; AccountChanged when the name is another Google account's by now, so nothing was sent, OutcomeUnknown when the worker was stopped in the middle of it, or NotBegun when it was stopped while the mail was being scheduled and found it only after its time.",
    })
  ),
  finished_at: opt(Schema.String),
  gmail_status: opt(
    Schema.Int.annotate({ description: "When failed: Gmail's HTTP status." })
  ),
  id: Schema.String,
  may_have_gone_out: opt(
    Schema.Boolean.annotate({
      description:
        "true while Gmail is asked to send it, and when failed with nobody knowing whether it went out.",
    })
  ),
  message_id: opt(Schema.String.annotate({ description: "When sent." })),
  notices: opt(
    Schema.Int.annotate({
      description:
        "When changed or failed: how many notices of it were given, whether or not one arrived.",
    })
  ),
  noticed_at: opt(
    Schema.String.annotate({ description: "When the last of them was given." })
  ),
  refused_by: opt(
    RefusedBy.annotate({
      description:
        "When failed as ToolRefused: who or what refused it, such as question: Google wants the person's own yes first.",
    })
  ),
  scheduled_at: Schema.String,
  sending_since: opt(
    Schema.String.annotate({ description: "When the run began to send it." })
  ),
  send_attempts: opt(
    Schema.Int.annotate({
      description:
        "How many times the worker tried to send it, also where Gmail was not asked in the end.",
    })
  ),
  person_told: opt(
    Schema.Boolean.annotate({
      description:
        "When changed or failed: whether notify::send is known to have told the person. While false they are told again, less and less often, for a month.",
    })
  ),
  send_at: Schema.String,
  send_at_given: opt(
    Schema.String.annotate({ description: "send_at with the offset given." })
  ),
  status: Status,
});
export type Scheduled = typeof Scheduled.Type;

export const listScheduled = defineFunction({
  title: "List scheduled mail",
  ...reads,
  description:
    "Lists scheduled sends, soonest first: the ones waiting, being sent, failed and changed, or with all the finished ones too, sent and cancelled, for as many days as keepFinishedDays says. One that did not go out stays until the person is known to have been told, or for the month in which they are told again and again.",
  error: Failure,
  id: "gmail::scheduled::list",
  input: Schema.Struct({
    account: opt(AccountLabel),
    all: opt(Schema.Boolean),
  }),
  output: Schema.Struct({ scheduled: Schema.Array(Scheduled) }),
});

export const cancelScheduled = defineFunction({
  title: "Cancel scheduled mail",
  ...writes,
  description:
    "Cancels a scheduled send that is still waiting, or dismisses a failed or changed one, or one left sending ten minutes after it began (which may have gone out). The draft stays in Gmail. One being sent cannot be stopped: the answer says sending, sent or gone.",
  error: Schema.Union([WriteFailure, ScheduleNotFound]),
  id: "gmail::scheduled::cancel",
  onBehalf: "nobody_else",
  input: Schema.Struct({ id: Id }),
  output: Scheduled,
});
