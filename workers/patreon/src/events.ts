/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What the worker raises as it happens: a membership that started, ended, changed or is about to
// lapse (patreon::on-membership, from a look at the memberships every poll_minutes). Observe it;
// never call it. Posts are not raised: Patreon's API gives a patron none.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { Instant } from "watching/backend";

import { Failure, optional, PatronStatus } from "./shapes.ts";

export const MembershipChange = Schema.Literals([
  "started",
  "ended",
  "changed",
  "lapsing",
]);
export type MembershipChange = typeof MembershipChange.Type;

export const Changed = Schema.Literals(["status", "tier", "amount"]);

/**
 * One change to one of the person's memberships: what identifies the membership and its change,
 * never what it costs or what was paid. An observer reads the rest with patreon::memberships::list.
 */
export const MembershipEvent = Schema.Struct({
  at: Instant.annotate({ description: "When the worker saw it." }),
  change: MembershipChange.annotate({
    description:
      "started: a membership the person did not have; ended: gone, or former_patron; changed: its status, tier or next amount moved; lapsing: it will end within lapse_days, because it is cancelled (nothing to pay next) or a payment was declined.",
  }),
  changed: optional(Schema.Array(Changed), "For changed: what moved."),
  event_id: Schema.NonEmptyString.annotate({
    description:
      "Stable for this change of this membership, patreon:<account>:membership:<membership id>:<change>:<epoch>.<counter>, the epoch chosen with the record's starting point and the counter one that only grows, kept with the record and advanced when the change is recorded (one for starts, ends and changes, one for lapses). Events are raised at least once: deduplicate on it.",
  }),
  membership_id: Schema.String.annotate({
    description:
      "The membership's id; patreon::memberships::list has its creator, tier, amounts and dates.",
  }),
  patron_status: optional(
    Schema.NullOr(PatronStatus),
    "The membership's status now: active_patron, declined_patron or former_patron; null for one that never paid, or for a status this worker does not know (the look then reports unknown_status). Left out for a membership Patreon no longer lists, or that the look raising the event could not read."
  ),
});
export type MembershipEvent = typeof MembershipEvent.Type;

export const onMembership = defineFunction({
  description:
    "Raised when one of the person's Patreon memberships starts, ends, changes tier, status or amount, or is about to lapse. Observe it; never call it.",
  id: "patreon::on-membership",
  input: MembershipEvent,
  output: MembershipEvent,
  private: true,
});

/** How a look ended when it did not raise and record everything. */
export const CheckCode = Schema.Literals([
  "read_failed",
  "record_unreadable",
  "raise_failed",
  "record_failed",
  "record_conflict",
  "gave_up",
  "due_full",
  "more_due",
  "unknown_status",
  "skipped",
  "starting_point",
]).annotate({
  description:
    "read_failed: the record could not be read, or Patreon answered without a memberships list (which counts as unread, never as none), so nothing was raised; record_unreadable: the record is not one this worker wrote, so it was left as it is and nothing was raised (deleting it starts again from a new starting point); raise_failed: an event's call failed (refused by the engine, or timed out and may have run) and it stays pending, so the next look raises it again under the same id, or reports gave_up once it may have landed raise_attempts times; record_failed: the record could not be written (before raising: nothing was raised; after: what was raised stays pending and is raised again); record_conflict: another copy of the worker wrote the record first, and this look's events are left to the next look; due_full: this look's changes would take the events waiting for this account past max_due, so it recorded nothing new and left the record where it was; it raised again what is due, up to raises_per_look, and the first look after the due list drains finds the net change since; more_due: the look raised raises_per_look events, the oldest, and left the rest due for the next look; gave_up: events raised raise_attempts times, by any copy, in ways that may have landed without being recorded were taken off the due list for good, their change recorded as seen; each is reported by id in given_up, which comes with gave_up, raise_failed, more_due, due_full, record_failed or record_conflict; unknown_status: a raised event's membership had a patron_status this worker does not know, and the event carries null for it; skipped: memberships Patreon listed that the look could not read (without a campaign to name them by, or missing from the answer) were left out of it and kept as recorded (skipped); starting_point: the first look for the account, or the first after its record was deleted, recorded a starting point and raised nothing.",
});

export const checkMemberships = defineFunction({
  description:
    "Looks at the person's memberships now and raises patreon::on-membership for each change since the last look. It runs by itself every poll_minutes. What a look saw is kept in iii's state, one record per account, shared by every copy of the worker; the first look for an account records what is there and raises nothing. Each event is raised at least once, but for one given up after raise_attempts raises that may have landed, which is reported with its id: reserved in the record, raised, then recorded as raised.",
  error: Failure,
  id: "patreon::memberships::check",
  // It writes the worker's own record and raises the worker's own event: it reaches nobody else.
  onBehalf: "nobody_else",
  input: Schema.Struct({}),
  output: Schema.Struct({
    code: optional(
      CheckCode,
      "Set on a starting point, and when the look did not end with everything raised and recorded; the wide event carries it too. A request to Patreon that fails fails the check itself, with connect's failure."
    ),
    skipped: optional(
      Schema.Int,
      "How many memberships Patreon listed that the look could not read (without a campaign to name them by, or missing from the answer); they were kept as recorded."
    ),
    given_up: optional(
      Schema.Array(Schema.String),
      "The event_id of each event this look gave up on: raised raise_attempts times, counted in its record across every copy and restart, each raise one that may have landed (timed out, or answered and not recorded), and taken off the due list for good. Reported by the look that takes them off, also when its write failed (record_failed) and may have landed; if that write did not land, the event stays due with its count as stored, and the next look of any copy acts on that count."
    ),
    first: Schema.Boolean.annotate({
      description:
        "True for the first look for the account: nothing was recorded for it. False when the look ended before the record was read.",
    }),
    memberships: Schema.Int,
    raised: Schema.Int.annotate({ description: "Events raised by this look." }),
  }),
});
