/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What the worker raises as it happens: a membership that started, ended, changed or is about to
// lapse (patreon::on-membership, from a look at the memberships every poll_minutes while something
// observes it, follow.ts). Observe it; never call it. Posts are not raised: Patreon's API gives a
// patron none.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { Instant } from "watching/backend";

import { optional, PatronStatus } from "./shapes.ts";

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
  at: Instant.annotate({
    description: "When the worker saw it: the look that raised it.",
  }),
  change: MembershipChange.annotate({
    description:
      "started: a membership the person did not have; ended: gone, or former_patron; changed: its status, tier or next amount moved; lapsing: it will end within lapse_days, because it is cancelled (nothing to pay next) or a payment was declined.",
  }),
  changed: optional(Schema.Array(Changed), "For changed: what moved."),
  event_id: Schema.NonEmptyString.annotate({
    description:
      "Stable for this change of this membership, patreon:<account>:membership:<membership id>:<change>:<epoch>.<counter>, the epoch chosen with the look's starting point and the counter one that only grows, kept per membership in what the last look saw and advanced when the change is recorded there (one for starts, ends and changes, one for lapses). Events are raised at least once: deduplicate on it.",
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
