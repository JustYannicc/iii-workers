/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What changed between what the last look saw of a person's memberships and a new look at them,
// as patreon::on-membership events in the order they go out, and what the look will have seen once
// they all went out: the cursor changes() keeps. Pure: the poll (follow.ts) reads Patreon.
//
// The cursor keeps no value Patreon gave, only fingerprints: per membership unkeyed SHA-256
// hashes of its status, tiers, next amount, run of pledging and open lapse, salted with the
// account and membership id. They tell a change apart; a reader of iii's state who knows those
// ids could still guess a small value, such as a status, by trying each. Beside them, two
// counters per membership that only grow: `gen` for starts, ends and changes, `lapses` for lapses.
// A change takes the next value of its counter, and the cursor that records the change carries
// it. An id is the membership, the change, the cursor's epoch (chosen with the starting point) and
// the counter. changes() asks again from the same cursor while anything behind it is due, and the
// counters are read from that cursor, never from the clock or from other memberships, so the same
// change comes out under the same id whatever else changed meanwhile, in every copy; the epoch
// keeps a cursor that was cleared and started again from giving an id already used.
import { createHash } from "node:crypto";

import { Schema } from "effect";

import type { Changed, MembershipEvent } from "./events.ts";
import { PatronStatus } from "./shapes.ts";
import type { Membership } from "./shapes.ts";

const DAY = 86_400_000;
const FORMER = "former_patron";

type Facet = typeof Changed.Type;
/** The facets a change can name, in the order it names them. */
const FACETS: readonly Facet[] = ["status", "tier", "amount"];

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

/** What the cursor keeps of one membership. */
export const Seen = Schema.Struct({
  amount: Schema.String,
  gen: Count,
  lapse: Schema.NullOr(Schema.String),
  lapses: Count,
  run: Schema.String,
  status: Schema.String,
  tiers: Schema.NullOr(Schema.String),
});
export type Seen = typeof Seen.Type;

/** What a look has seen of one account's memberships: the cursor changes() keeps. */
export const Cursor = Schema.Struct({
  account: Schema.String.annotate({
    description:
      "The connected account the look read: a cursor of another account starts again from now.",
  }),
  epoch: Schema.String.annotate({
    description:
      "Chosen when the starting point was recorded, and part of every event id: a cursor cleared and started again never gives an id already used.",
  }),
  memberships: Schema.Record(Schema.String, Seen),
  unread: Schema.Array(Schema.String).annotate({
    description:
      "Memberships Patreon listed that no look could read yet: when one can, it is a starting point and raises nothing.",
  }),
  version: Schema.Literal(1),
});
export type Cursor = typeof Cursor.Type;

/** The cursor as changes() keeps it: JSON. */
export const CursorJson = Schema.fromJsonString(Cursor);

/** A status Patreon gave, as an event carries it: one of the three it documents, or null. */
export const statusOf = (
  status: string | null
): typeof PatronStatus.Type | null =>
  Schema.is(PatronStatus)(status) ? status : null;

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
 * within lapseDays. Which lapse it is depends on the membership's status and end date alone,
 * never on when the look ran: only whether it qualifies yet does.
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

/** The fingerprints of a membership seen now; tiers from the cursor when this look has none. */
const facetsOf = (
  membership: Membership,
  was: Seen | undefined,
  hash: Hash
) => {
  const { id } = membership;
  const tiers = tierKey(membership);
  return {
    amount: hash(id, "amount", String(membership.will_pay_amount_cents ?? "")),
    run: hash(id, "run", membership.pledge_relationship_start ?? ""),
    status: hash(id, "status", membership.patron_status ?? ""),
    tiers:
      tiers === undefined ? (was?.tiers ?? null) : hash(id, "tiers", tiers),
  };
};

type Facets = ReturnType<typeof facetsOf>;

/** A change of a membership, before it has an id. */
interface Found {
  readonly change: "started" | "ended" | "changed";
  readonly changed?: readonly Facet[];
}

/** What moved between two looks at an active membership. Tiers count only when fetched now. */
const movedOf = (was: Seen, now: Facets, tiersFetched: boolean) => {
  const moved: Readonly<Record<Facet, boolean>> = {
    amount: was.amount !== now.amount,
    status: was.status !== now.status,
    tier: tiersFetched && was.tiers !== null && was.tiers !== now.tiers,
  };
  return FACETS.filter((facet) => moved[facet]);
};

/** The change between the cursor and now, if any. */
const changeOf = (
  was: Seen | undefined,
  now: Facets,
  ended: string,
  tiersFetched: boolean
): Found | undefined => {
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
  const changed = movedOf(was, now, tiersFetched);
  return changed.length > 0 ? { change: "changed", changed } : undefined;
};

/** One event: what identifies the membership and its change, and its status when listed. */
const eventOf = (
  base: Omit<MembershipEvent, "changed" | "patron_status">,
  changed: readonly Facet[] | undefined,
  status: typeof PatronStatus.Type | null | undefined
): MembershipEvent => {
  const named = changed === undefined ? base : { ...base, changed };
  return status === undefined ? named : { ...named, patron_status: status };
};

interface StepContext {
  readonly at: string;
  readonly ended: string;
  readonly eventId: (id: string, change: string, counter: number) => string;
  readonly first: boolean;
  readonly hash: Hash;
  readonly lapseDays: number;
  readonly now: number;
}

/** What one membership seen now gives: what the cursor keeps of it, and the events it adds. */
interface Step {
  readonly record: Seen;
  readonly events: readonly MembershipEvent[];
}

/** One membership seen now: what the cursor keeps of it, and the events it adds. */
const stepOf = (
  membership: Membership,
  was: Seen | undefined,
  context: StepContext
): Step => {
  const { id } = membership;
  const { at, eventId, hash } = context;
  const status = statusOf(membership.patron_status);
  const facets = facetsOf(membership, was, hash);
  const found = context.first
    ? undefined
    : changeOf(was, facets, context.ended, membership.tiers !== undefined);
  const gen = (was?.gen ?? 0) + (found === undefined ? 0 : 1);
  const events: MembershipEvent[] = [];
  if (found !== undefined) {
    const base = {
      at,
      change: found.change,
      event_id: eventId(id, found.change, gen),
      membership_id: id,
    };
    events.push(eventOf(base, found.changed, status));
  }
  const lapse = lapseOf(membership, context.now, context.lapseDays);
  const lapseKey = lapse === null ? null : hash(id, "lapse", lapse);
  const newLapse =
    !context.first && lapseKey !== null && lapseKey !== was?.lapse;
  const lapses = (was?.lapses ?? 0) + (newLapse ? 1 : 0);
  if (newLapse) {
    const base = {
      at,
      change: "lapsing" as const,
      event_id: eventId(id, "lapsing", lapses),
      membership_id: id,
    };
    events.push(eventOf(base, undefined, status));
  }
  return { events, record: { ...facets, gen, lapse: lapseKey, lapses } };
};

/**
 * The memberships the cursor had that this look does not list: ended, unless the look could not
 * read them (`skipped`), and kept as ended so their counters carry on if they come back.
 */
const endedSince = (
  before: Cursor | undefined,
  seen: Readonly<Record<string, Seen>>,
  skipped: ReadonlySet<string>,
  context: Pick<StepContext, "at" | "eventId"> & {
    readonly endedOf: (id: string) => string;
  }
) => {
  const kept: Record<string, Seen> = {};
  const events: MembershipEvent[] = [];
  for (const [id, was] of Object.entries(before?.memberships ?? {})) {
    const unchanged = skipped.has(id) || was.status === context.endedOf(id);
    if (seen[id] !== undefined) {
      continue;
    }
    if (unchanged) {
      kept[id] = was;
      continue;
    }
    const gen = was.gen + 1;
    kept[id] = { ...was, gen, lapse: null, status: context.endedOf(id) };
    events.push({
      at: context.at,
      change: "ended",
      event_id: context.eventId(id, "ended", gen),
      membership_id: id,
    });
  }
  return { events, kept };
};

/** What a look needs besides the cursor and the memberships. */
export interface DiffOptions {
  /** The connected account read, the first part of every id. */
  readonly account: string;
  /** When the look ran, in ms: the events' `at`, and what decides whether a lapse is near yet. */
  readonly at: number;
  /** The epoch for a starting point; a cursor keeps its own. */
  readonly epoch: string;
  readonly lapseDays: number;
  /** Memberships Patreon listed that this look could not read: kept as recorded, not ended. */
  readonly skipped: readonly string[];
}

/** What one look found, and what it will have seen once its changes all went out. */
export interface Diff {
  readonly changes: readonly MembershipEvent[];
  readonly cursor: Cursor;
  /** Events whose membership has a status this worker does not know, carried as null. */
  readonly unknownStatus: number;
}

/**
 * The changes since `before` (none for a starting point, when `before` is undefined), in the
 * order they go out, and the cursor once they all went out. The same `before` and memberships
 * give the same changes under the same ids, whenever asked, but for a lapse that only now came
 * within lapse_days.
 */
export const diff = (
  before: Cursor | undefined,
  now: readonly Membership[],
  options: DiffOptions
): Diff => {
  const { account } = options;
  const hash: Hash = (id, facet, value) => hashOf(account, id, facet, value);
  const endedOf = (id: string) => hash(id, "status", FORMER);
  const epoch = before?.epoch ?? options.epoch;
  const context = {
    at: new Date(options.at).toISOString(),
    endedOf,
    eventId: (id: string, change: string, counter: number) =>
      `patreon:${account}:membership:${id}:${change}:${epoch}.${counter}`,
    hash,
    lapseDays: options.lapseDays,
    now: options.at,
  };
  const first = before === undefined;
  const seen: Record<string, Seen> = {};
  const changes: MembershipEvent[] = [];
  let unknownStatus = 0;

  // A membership skipped at the starting point waits as unread; when it can be read it is a
  // starting point for itself, and raises nothing.
  const unread = new Set(before?.unread);
  for (const membership of now) {
    const { record, events } = stepOf(
      membership,
      before?.memberships[membership.id],
      {
        ...context,
        ended: endedOf(membership.id),
        first: first || unread.has(membership.id),
      }
    );
    seen[membership.id] = record;
    changes.push(...events);
    const unknown =
      membership.patron_status !== null &&
      statusOf(membership.patron_status) === null;
    unknownStatus += unknown ? events.length : 0;
  }

  const skipped = new Set(options.skipped);
  const gone = endedSince(before, seen, skipped, context);
  changes.push(...gone.events);
  const memberships = { ...seen, ...gone.kept };

  return {
    changes,
    cursor: {
      account,
      epoch,
      memberships,
      // Only the starting point leaves memberships unread, and one stays unread only while it is
      // still skipped: a membership first seen skipped later, or gone and back, is new, and starts.
      unread: first
        ? options.skipped.filter((id) => memberships[id] === undefined)
        : [...unread].filter(
            (id) => skipped.has(id) && memberships[id] === undefined
          ),
      version: 1,
    },
    unknownStatus,
  };
};
