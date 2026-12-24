/* oxlint-disable max-classes-per-file, no-redeclare -- the failures are one-line tagged classes; a schema and its type share a name. */
// Sending later. Gmail's API cannot schedule a message, so the worker keeps the draft in Gmail
// and waits itself, durably (iii-effect-workflow: the wait survives restarts), then sends the
// draft with gmail::drafts::send.
import { AccountLabel } from "connect/contracts";
import { Id } from "connect/service";
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";

import {
  Compose,
  DraftNotFound,
  InvalidMessage,
  TooLarge,
} from "./compose-contracts.ts";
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
  "failed",
  "cancelled",
]).annotate({
  description:
    "waiting until send_at; sending: Gmail is being asked now, too late to cancel (a send still sending ten minutes after it began, left there by an outage, may be dismissed: it may have gone out); sent; gone: the draft was sent or deleted by hand before the time, so nothing was sent; failed: Gmail refused (the draft is still there), or its answers kept getting lost (it may have gone out: gmail::drafts::get answers DraftNotFound if it did); cancelled.",
});

export const Scheduled = Schema.Struct({
  account: Schema.String,
  draft_id: Schema.String,
  failure: opt(
    Schema.String.annotate({
      description:
        "When failed: the failure's tag, such as ServiceRefused, or AccountChanged when the name is another Google account's by now, so nothing was sent.",
    })
  ),
  finished_at: opt(Schema.String),
  gmail_status: opt(
    Schema.Int.annotate({ description: "When failed: Gmail's HTTP status." })
  ),
  id: Schema.String,
  message_id: opt(Schema.String.annotate({ description: "When sent." })),
  scheduled_at: Schema.String,
  sending_since: opt(
    Schema.String.annotate({ description: "When the run began to send it." })
  ),
  send_attempts: opt(
    Schema.Int.annotate({
      description: "How many times Gmail was asked to send it.",
    })
  ),
  send_at: Schema.String,
  status: Status,
});
export type Scheduled = typeof Scheduled.Type;

export const createScheduled = defineFunction({
  ...writes,
  description:
    "Sends an email from a Gmail account at a time: an existing draft (draft_id), or a new one composed from the same fields as gmail::drafts::create. The draft stays in Gmail until then, and the person may still change it there; if they send or delete it first, nothing is sent.",
  error: Schema.Union([
    Failure,
    InvalidMessage,
    TooLarge,
    DraftNotFound,
    InvalidTime,
  ]),
  id: "gmail::scheduled::create",
  input: Schema.Struct({
    ...Compose.fields,
    account: AccountLabel.annotate({
      description:
        "Which connected Google account sends it, such as work. Named, so a later change of the default account does not move the send.",
    }),
    draft_id: opt(
      Id.annotate({
        description:
          "Send this draft; without it, a draft is made from the other fields.",
      })
    ),
    send_at: Schema.String.annotate({
      description:
        "When to send, as an ISO 8601 time with its offset, such as 2026-12-24T08:00:00+01:00. A time already past sends at once.",
    }),
  }),
  output: Scheduled,
});

export const listScheduled = defineFunction({
  ...reads,
  description:
    "Lists scheduled sends, soonest first: the ones waiting, being sent and failed, or with all the finished ones too, for as many days as keepFinishedDays says.",
  error: Failure,
  id: "gmail::scheduled::list",
  input: Schema.Struct({
    account: opt(AccountLabel),
    all: opt(Schema.Boolean),
  }),
  output: Schema.Struct({ scheduled: Schema.Array(Scheduled) }),
});

export const cancelScheduled = defineFunction({
  ...writes,
  description:
    "Cancels a scheduled send that is still waiting, or dismisses a failed one, or one left sending ten minutes after it began (which may have gone out). The draft stays in Gmail. One being sent cannot be stopped: the answer says sending, sent or gone.",
  error: Schema.Union([Failure, ScheduleNotFound]),
  id: "gmail::scheduled::cancel",
  input: Schema.Struct({ id: Id }),
  output: Scheduled,
});
