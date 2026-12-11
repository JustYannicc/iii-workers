/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What the worker raises as it happens: a membership that started, ended, changed or is about to
// lapse (patreon::on-membership, from a look at the memberships every poll_minutes), and a new post
// from a creator the person supports (patreon::on-post, raised by patreon::posts::check, which
// refuses: Patreon's API gives a patron no posts). Observe them; never call them.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { Instant } from "watching/backend";

import { Failure, Membership, optional, PatreonId, Post } from "./shapes.ts";

export const MembershipChange = Schema.Literals([
  "started",
  "ended",
  "changed",
  "lapsing",
]);
export type MembershipChange = typeof MembershipChange.Type;

export const Changed = Schema.Literals(["status", "tier", "amount"]);

/** One change to one of the person's memberships. */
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
  membership: optional(
    Membership,
    "The membership as patreon::memberships::list gives it; left out for one Patreon no longer lists, or that the look raising the event could not read."
  ),
  membership_id: Schema.String.annotate({
    description: "The membership's id.",
  }),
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

/** A new post from a creator the person supports. */
export const PostEvent = Schema.Struct({
  at: Instant.annotate({ description: "When the worker saw it." }),
  campaign: Schema.Struct({
    id: PatreonId,
    name: Schema.String,
    url: Schema.String,
  }),
  event_id: Schema.NonEmptyString.annotate({
    description:
      "Stable for this post, patreon:<account>:post:<post id>. Events are raised at least once: deduplicate on it.",
  }),
  post: Post,
});
export type PostEvent = typeof PostEvent.Type;

export const onPost = defineFunction({
  description:
    "Raised by patreon::posts::check when a creator the person supports publishes a post they can see. That check fails with NotOffered, since Patreon's API gives a patron no posts, so nothing raises it. Observe it; never call it.",
  id: "patreon::on-post",
  input: PostEvent,
  output: PostEvent,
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
  "skipped",
]).annotate({
  description:
    "read_failed: the record could not be read, so nothing was raised; record_unreadable: the record is not one this worker wrote, so it was left as it is and nothing was raised (deleting it starts again from a new starting point); raise_failed: an event did not reach the engine and stays pending, so the next look raises it again; record_failed: the record could not be written (before raising: nothing was raised; after: what was raised stays pending and is raised again); record_conflict: another copy of the worker wrote the record first, and this look's events are left to the next look; gave_up: events this copy raised raise_attempts times are still pending and no longer raised by it (given_up); skipped: memberships Patreon listed that the look could not read (without a campaign to name them by, or missing from the answer) were left out of it and kept as recorded (skipped).",
});

export const checkMemberships = defineFunction({
  description:
    "Looks at the person's memberships now and raises patreon::on-membership for each change since the last look. It runs by itself every poll_minutes. What a look saw is kept in iii's state, one record per account, shared by every copy of the worker; the first look for an account records what is there and raises nothing. Each event is raised at least once: reserved in the record, raised, then recorded as raised.",
  error: Failure,
  id: "patreon::memberships::check",
  input: Schema.Struct({}),
  output: Schema.Struct({
    code: optional(
      CheckCode,
      "Set when the look did not end with everything raised and recorded; the wide event carries it too."
    ),
    skipped: optional(
      Schema.Int,
      "How many memberships Patreon listed that the look could not read (without a campaign to name them by, or missing from the answer); they were kept as recorded."
    ),
    given_up: optional(
      Schema.Array(Schema.String),
      "The event_id of each pending event this copy raised raise_attempts times, and raises no more."
    ),
    first: Schema.Boolean.annotate({
      description:
        "True for the first look for the account: nothing was recorded for it.",
    }),
    memberships: Schema.Int,
    raised: Schema.Int.annotate({ description: "Events raised by this look." }),
  }),
});
