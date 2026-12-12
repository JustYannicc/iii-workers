/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What changed between what was recorded for a person's memberships and a new look at them, as
// patreon::on-membership events to raise, and the record that reserves them. Pure: the follower
// (follow.ts) reads, reserves, raises and records.
//
// The record keeps no value Patreon gave, only fingerprints: per membership unkeyed SHA-256
// hashes of its status, tiers, next amount, run of pledging and open lapse, salted with the
// account and membership id. They tell a change apart; a reader of iii's state who knows those
// ids could still guess a small value, such as a status, by trying each. Beside them, two
// counters that only grow: `gen` for starts, ends and changes, `lapses` for lapses. A new event
// takes the next value of its counter, and is reserved as pending in the record by the same
// compare-and-set that advances it, before it is raised. An id is the membership, the change, the
// record's epoch (chosen with the starting point) and the counter, so it is never reused for
// another event, not even after the record was lost and started again, and copies of the worker
// never raise one change under two ids.
import { createHash } from "node:crypto";

import { Schema, Struct } from "effect";

import type { MembershipEvent } from "./events.ts";
import { PatronStatus } from "./shapes.ts";
import type { Membership } from "./shapes.ts";

const DAY = 86_400_000;
const FORMER = "former_patron";

export const Facet = Schema.Literals(["status", "tier", "amount"]);
type Facet = typeof Facet.Type;

/** An event reserved and not yet known raised: what is needed to raise it again, no values. */
export const Pending = Schema.Struct({
  at: Schema.String,
  /** Raises of it that may have landed, by any copy: claimed before each raise, a refused one taken back. */
  attempts: Schema.optionalKey(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
  ),
  change: Schema.Literals(["started", "ended", "changed", "lapsing"]),
  changed: Schema.optionalKey(Schema.Array(Facet)),
  event_id: Schema.String,
  membership_id: Schema.String,
});
export type Pending = typeof Pending.Type;

/** What the record keeps of one membership. */
export const Seen = Schema.Struct({
  amount: Schema.String,
  gen: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  lapse: Schema.optionalKey(Schema.String),
  lapses: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  run: Schema.String,
  status: Schema.String,
  tiers: Schema.optionalKey(Schema.String),
});
export type Seen = typeof Seen.Type;

/** What the follower records for one account. */
export const Followed = Schema.Struct({
  epoch: Schema.String.annotate({
    description:
      "Chosen when the starting point was recorded, and part of every event id: a record lost and started again never gives an id already used.",
  }),
  memberships: Schema.Record(Schema.String, Seen),
  pending: Schema.Array(Pending),
  unread: Schema.Array(Schema.String).annotate({
    description:
      "Memberships Patreon listed that no look could read yet: when one can, it is a starting point and raises nothing.",
  }),
  version: Schema.Literal(3),
});
export type Followed = typeof Followed.Type;

/** An unkeyed fingerprint of one fact about one membership of one account. */
const hashOf = (account: string, id: string, facet: string, value: string) =>
  createHash("sha256")
    .update(`${account}\u0000${id}\u0000${facet}\u0000${value}`)
    .digest("base64url")
    .slice(0, 22);

const tierKey = (membership: Membership) =>
  membership.tiers === undefined
    ? undefined
    : membership.tiers
        .map(({ id }) => id)
        .toSorted()
        .join(",");

/**
 * Which lapse a membership is in, or null: it covers money today, and either nothing is due next
 * (cancelled) or a payment was declined, and its next charge date, when Patreon gives one, is
 * within lapseDays.
 */
const lapseOf = (
  membership: Membership,
  now: number,
  lapseDays: number
): string | null => {
  const covered = (membership.currently_entitled_amount_cents ?? 0) > 0;
  const declined = membership.patron_status === "declined_patron";
  const cancelled =
    membership.patron_status === "active_patron" &&
    membership.will_pay_amount_cents === 0;
  if (lapseDays === 0 || !covered || !(declined || cancelled)) {
    return null;
  }
  const ends =
    membership.next_charge_date === undefined
      ? Number.NaN
      : Date.parse(membership.next_charge_date);
  if (!Number.isNaN(ends) && ends - now > lapseDays * DAY) {
    return null;
  }
  return `${membership.patron_status}:${membership.next_charge_date ?? ""}`;
};

type Hash = (id: string, facet: string, value: string) => string;

/** The fingerprints of a membership seen now; tiers from the record when this look has none. */
const facetsOf = (
  membership: Membership,
  was: Seen | undefined,
  hash: Hash
) => {
  const { id } = membership;
  const tiers = tierKey(membership);
  const tiersSeen = tiers === undefined ? was?.tiers : hash(id, "tiers", tiers);
  return {
    amount: hash(id, "amount", String(membership.will_pay_amount_cents ?? "")),
    run: hash(id, "run", membership.pledge_relationship_start ?? ""),
    status: hash(id, "status", membership.patron_status ?? ""),
    ...(tiersSeen === undefined ? {} : { tiers: tiersSeen }),
  };
};

type Facets = ReturnType<typeof facetsOf>;

/** The change between the record and now, if any. Tiers count only when this look fetched them. */
const changeOf = (
  was: Seen | undefined,
  now: Facets,
  ended: string,
  tiersFetched: boolean
):
  | {
      readonly change: "started" | "ended" | "changed";
      readonly changed?: Facet[];
    }
  | undefined => {
  const gone = was === undefined || was.status === ended;
  const here = now.status !== ended;
  if (gone) {
    return here ? { change: "started" } : undefined;
  }
  if (!here) {
    return { change: "ended" };
  }
  // A new run of pledging while both looks are active: it ended and started again in between.
  if (was.run !== now.run) {
    return { change: "started" };
  }
  const changed: Facet[] = [
    ...(was.status === now.status ? [] : (["status"] as const)),
    ...(!tiersFetched || was.tiers === undefined || was.tiers === now.tiers
      ? []
      : (["tier"] as const)),
    ...(was.amount === now.amount ? [] : (["amount"] as const)),
  ];
  return changed.length > 0 ? { change: "changed", changed } : undefined;
};

/** One membership seen now: what to record of it, and the events it adds. */
const stepOf = (
  membership: Membership,
  was: Seen | undefined,
  context: {
    readonly at: string;
    readonly ended: string;
    readonly eventId: (id: string, change: string, counter: number) => string;
    readonly first: boolean;
    readonly hash: Hash;
    readonly lapseDays: number;
    readonly now: number;
  }
): { readonly record: Seen; readonly events: readonly Pending[] } => {
  const { id } = membership;
  const { at, eventId, hash } = context;
  const facets = facetsOf(membership, was, hash);
  const found = context.first
    ? undefined
    : changeOf(was, facets, context.ended, membership.tiers !== undefined);
  // gen only grows: a record after a give-up never equals one that held the event, so a copy that
  // read the record before can never write a given-up event back.
  const gen = (was?.gen ?? 0) + (found === undefined ? 0 : 1);
  const events: Pending[] = [];
  if (found !== undefined) {
    events.push({
      at,
      change: found.change,
      ...(found.changed === undefined ? {} : { changed: found.changed }),
      event_id: eventId(id, found.change, gen),
      membership_id: id,
    });
  }
  const lapse = lapseOf(membership, context.now, context.lapseDays);
  const lapseKey = lapse === null ? undefined : hash(id, "lapse", lapse);
  const newLapse =
    !context.first && lapseKey !== undefined && lapseKey !== was?.lapse;
  const lapses = (was?.lapses ?? 0) + (newLapse ? 1 : 0);
  if (newLapse) {
    events.push({
      at,
      change: "lapsing",
      event_id: eventId(id, "lapsing", lapses),
      membership_id: id,
    });
  }
  return {
    events,
    record: {
      ...facets,
      gen,
      lapses,
      ...(lapseKey === undefined ? {} : { lapse: lapseKey }),
    },
  };
};

/**
 * The record that reserves this look's new events (the first look for an account records a
 * starting point and reserves nothing), and every event pending in it, new or left from before.
 */
export const reserve = (
  before: Followed | undefined,
  now: readonly Membership[],
  options: {
    readonly account: string;
    readonly at: number;
    /** The epoch for a starting point; a record keeps its own. */
    readonly epoch: string;
    readonly lapseDays: number;
    /** Memberships Patreon listed that this look could not read: kept as recorded, not ended. */
    readonly skipped: readonly string[];
  }
): { readonly next: Followed; readonly added: number } => {
  const { account } = options;
  const at = new Date(options.at).toISOString();
  const hash: Hash = (id, facet, value) => hashOf(account, id, facet, value);
  const ended = (id: string) => hash(id, "status", FORMER);
  const epoch = before?.epoch ?? options.epoch;
  const eventId = (id: string, change: string, counter: number) =>
    `patreon:${account}:membership:${id}:${change}:${epoch}.${counter}`;
  const first = before === undefined;
  const memberships: Record<string, Seen> = {};
  const added: Pending[] = [];

  // A membership skipped at the starting point waits as unread; when it can be read it is a
  // starting point for itself, and raises nothing.
  const unread = new Set(before?.unread);
  for (const membership of now) {
    const { record, events } = stepOf(
      membership,
      before?.memberships[membership.id],
      {
        at,
        ended: ended(membership.id),
        eventId,
        first: first || unread.has(membership.id),
        hash,
        lapseDays: options.lapseDays,
        now: options.at,
      }
    );
    memberships[membership.id] = record;
    added.push(...events);
  }

  // A membership Patreon no longer lists has ended; it stays recorded as ended, so its counters
  // carry on if it comes back.
  const skipped = new Set(options.skipped);
  for (const [id, was] of Object.entries(before?.memberships ?? {})) {
    if (memberships[id] !== undefined) {
      continue;
    }
    if (skipped.has(id)) {
      memberships[id] = was;
      continue;
    }
    if (was.status === ended(id)) {
      memberships[id] = was;
      continue;
    }
    const gen = was.gen + 1;
    memberships[id] = {
      ...Struct.omit(was, ["lapse"]),
      gen,
      status: ended(id),
    };
    added.push({
      at,
      change: "ended",
      event_id: eventId(id, "ended", gen),
      membership_id: id,
    });
  }

  return {
    added: added.length,
    next: {
      memberships,
      epoch,
      pending: [...(before?.pending ?? []), ...added],
      // Only the starting point leaves memberships unread, and one stays unread only while it is
      // still skipped: a membership first seen skipped later, or gone and back, is new, and starts.
      unread: first
        ? options.skipped.filter((id) => memberships[id] === undefined)
        : [...unread].filter(
            (id) => skipped.has(id) && memberships[id] === undefined
          ),
      version: 3,
    },
  };
};

/** A status Patreon gave, as an event carries it: one of the three it documents, or null. */
export const statusOf = (
  status: string | null
): typeof PatronStatus.Type | null =>
  Schema.is(PatronStatus)(status) ? status : null;

/**
 * A pending event as raised: what identifies the membership and its change, with its status as
 * this look sees it when Patreon lists it. Named field by field, so neither the record's
 * bookkeeping nor what the membership is with, or costs, rides along.
 */
export const eventOf = (
  pending: Pending,
  now: readonly Membership[]
): MembershipEvent => {
  const membership = now.find(({ id }) => id === pending.membership_id);
  return {
    ...Struct.pick(pending, [
      "at",
      "change",
      "changed",
      "event_id",
      "membership_id",
    ]),
    ...(membership === undefined
      ? {}
      : { patron_status: statusOf(membership.patron_status) }),
  };
};
