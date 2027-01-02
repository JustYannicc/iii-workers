/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Snoozing a conversation: out of the inbox now, back in it, unread, at a time. Gmail's API has no
// snooze, so the worker does it the way Gmail does to the person's eye: archive, wait durably
// (iii-effect-workflow), put back. It does not show in Gmail's own Snoozed list.
import { AccountLabel } from "connect/contracts";
import { Id } from "connect/service";
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";

import { WriteFailure } from "./asks.ts";
import { OnlyDrafts } from "./label-failures.ts";
import { InvalidTime, ScheduleNotFound } from "./scheduled-contracts.ts";
import { service } from "./service.ts";
import { AccountChanged } from "./whose.ts";

const { Failure } = service;
const opt = Schema.optionalKey;

export const Snoozed = Schema.Struct({
  account: Schema.String,
  archived_at: opt(
    Schema.String.annotate({
      description:
        "When its conversation had been archived. Missing while that is under way, and on older ones.",
    })
  ),
  failure: opt(
    Schema.String.annotate({
      description:
        "When failed: the failure's tag, such as ServiceRefused; AccountChanged when the name is another Google account's by now; OutcomeUnknown when the worker was cut short while putting it back.",
    })
  ),
  finished_at: opt(Schema.String),
  gmail_status: opt(Schema.Int),
  id: Schema.String,
  snoozed_at: Schema.String,
  returning_by: opt(
    Schema.Literals(["run", "cancel"]).annotate({
      description:
        "What put it back last: its run, when it was due, or a cancel.",
    })
  ),
  returning_since: opt(
    Schema.String.annotate({
      description: "When it was last begun to be put back.",
    })
  ),
  status: Schema.Literals([
    "waiting",
    "returning",
    "back",
    "failed",
    "cancelled",
  ]).annotate({
    description:
      "waiting until until; returning: being put back now; back in the inbox; failed: it could not be archived or put back, or nobody knows whether it was (failure OutcomeUnknown), so it may still be archived; cancelled: put back early by gmail::snoozed::cancel, or its conversation no longer exists.",
  }),
  thread_id: Schema.String,
  until: Schema.String,
});
export type Snoozed = typeof Snoozed.Type;

export const createSnoozed = defineFunction({
  title: "Snooze a conversation",
  ...writes,
  description:
    "Snoozes a Gmail conversation: takes it out of the inbox now and puts it back, unread, at a time.",
  error: Schema.Union([WriteFailure, InvalidTime, OnlyDrafts]),
  id: "gmail::snoozed::create",
  onBehalf: "nobody_else",
  input: Schema.Struct({
    account: AccountLabel.annotate({
      description: "Which connected Google account, such as work.",
    }),
    thread_id: Id,
    until: Schema.String.annotate({
      description:
        "When it comes back, as an ISO 8601 time with its offset, such as 2026-12-24T08:00:00+01:00.",
    }),
  }),
  output: Snoozed,
});

export const listSnoozed = defineFunction({
  title: "List snoozed conversations",
  ...reads,
  description:
    "Lists snoozed conversations, soonest back first: the ones waiting and failed, or with all the finished ones too, for as many days as keepFinishedDays says.",
  error: Failure,
  id: "gmail::snoozed::list",
  input: Schema.Struct({
    account: opt(AccountLabel),
    all: opt(Schema.Boolean),
  }),
  output: Schema.Struct({ snoozed: Schema.Array(Snoozed) }),
});

export const cancelSnoozed = defineFunction({
  title: "Bring a conversation back now",
  ...writes,
  description:
    "Unsnoozes a conversation: puts it back in the inbox now and stops the wait. A snooze that failed to come back is put back and dismissed. When it cannot be put back it stays listed as failed, to be cancelled again; when the conversation no longer exists it is dismissed.",
  error: Schema.Union([
    WriteFailure,
    ScheduleNotFound,
    OnlyDrafts,
    AccountChanged,
  ]),
  id: "gmail::snoozed::cancel",
  onBehalf: "nobody_else",
  input: Schema.Struct({ id: Id }),
  output: Snoozed,
});
