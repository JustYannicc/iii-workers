import { resetLead } from "pool-routing/claude-windows";

import { LONGEST_CARRIED_MS } from "./readings.ts";
import type { WindowReading } from "./readings.ts";

const lead = resetLead({ billing: "quota", provider: "codex" });

// Codex dates in whole seconds, so answers this close can share a date.
const sameAnswer = 2000;

/** One answer about a limit that has a date. */
export type DatedAnswer = Pick<
  WindowReading,
  "bucket" | "limit" | "observedAt" | "remaining"
> & { readonly periodMs: number; readonly resetAt: number };

/** Answers whose dates lie at most a minute from the latest of them. */
interface Group {
  /** The answer that came after them all. */
  readonly after: number | undefined;
  readonly last: number;
  /** Whether the last one shows a whole limit. */
  readonly whole: boolean;
  readonly period: number;
  first: number;
  earliest: number;
  latest: number;
  /** The date stayed while the answers went on. */
  begun: boolean;
  /** The last answer before the limit was whole again. */
  freed: number;
}

/** Answers in a row that are all of one period, or all of an unused limit. */
interface Stretch {
  first: number;
  /** The dates that the answers of an unused limit moved through. */
  earliest: number;
  readonly latest: number;
  /** From this answer on they keep the latest date. Never for an unused limit. */
  readonly from: number;
}

/** What the readings tell about one limit, from the last answer back. */
export interface Trail {
  own?: DatedAnswer;
  next?: DatedAnswer;
  group?: Group;
  /** From the last one back. */
  readonly stretches: Stretch[];
  /** A period ran out, and the next one waited for its first use. */
  waits: boolean;
  /** The stretch that the dates are read from. */
  place: number;
}

export const newTrail = (): Trail => ({
  place: 0,
  stretches: [],
  waits: false,
});

const fullPeriodAhead = ({ observedAt, periodMs, resetAt }: DatedAnswer) =>
  Math.abs(resetAt - observedAt - periodMs) <= lead;

// Codex dates a limit nobody has used one whole period ahead of every answer, so
// the date moves as fast as the answers until the first use. A period has begun
// once its date stays. Until then a whole limit counts as unused, and so does
// one lowered by a booking whose date was given up before it was reached.
const isUnused = ({ after, begun, latest, whole }: Group) =>
  !begun && (whole || (after !== undefined && after + lead < latest));

/** Ends the group in hand and says what its answers are. */
export const closeGroup = (trail: Trail) => {
  const { group, stretches } = trail;
  if (!group) {
    return;
  }
  delete trail.group;
  const later = stretches.at(-1);
  const { earliest, first, last, latest, period } = group;
  const waited =
    later?.from === Infinity && later.first - last < LONGEST_CARRIED_MS
      ? later
      : undefined;
  if (isUnused(group)) {
    if (waited) {
      waited.first = first;
      waited.earliest = earliest;
    } else {
      stretches.push({ earliest, first, from: Infinity, latest });
    }
    return;
  }
  // A new account waits as well, and so may one that comes back or was reset by
  // hand. Only a wait right after a period that ran out tells how the next
  // ones begin.
  trail.waits ||=
    waited !== undefined &&
    waited.first + lead >= latest &&
    waited.latest - waited.earliest > 2 * lead;
  // Answers from before the first use can lie close enough to join the group.
  const from = Math.max(latest - period - lead, group.freed + 1);
  stretches.push({ earliest, first, from, latest });
};

const join = (group: Group, w: DatedAnswer, next: DatedAnswer | undefined) => {
  group.first = w.observedAt;
  group.earliest = Math.min(group.earliest, w.resetAt);
  group.latest = Math.max(group.latest, w.resetAt);
  if (!fullPeriodAhead(w)) {
    group.begun = true;
  } else if (w.remaining !== w.limit && next && next.remaining === next.limit) {
    // A booking lowered it, and the next answer still had all of it.
    group.freed = Math.max(group.freed, w.observedAt);
  }
};

/** Follows one limit back in time, answer by answer. */
export const followBack = (trail: Trail, w: DatedAnswer) => {
  // Two captures can hold the same answer.
  if (trail.own && trail.own.observedAt - w.observedAt >= sameAnswer) {
    trail.next = trail.own;
  }
  trail.own = w;
  // Measured from the latest date, never from the last one. Otherwise the moving
  // dates of an unused limit would all become one period.
  if (trail.group && Math.abs(trail.group.latest - w.resetAt) > lead) {
    closeGroup(trail);
  }
  trail.group ??= {
    after: trail.next?.observedAt,
    begun: false,
    earliest: w.resetAt,
    first: w.observedAt,
    freed: -Infinity,
    last: w.observedAt,
    latest: w.resetAt,
    period: w.periodMs,
    whole: w.remaining === w.limit,
  };
  join(trail.group, w, trail.next);
};

/** The date of this answer for the plan. Asked for each answer again, in the
 * same order. All answers of a period have its latest date: an earlier one could
 * be over in a minute that still has the balance, and the plan allows for a
 * limit that refills a little before its date. */
export const dateOf = (trail: Trail, { observedAt }: DatedAnswer) => {
  let stretch = trail.stretches[trail.place];
  while (stretch && observedAt < stretch.first) {
    trail.place += 1;
    stretch = trail.stretches[trail.place];
  }
  return stretch && observedAt >= stretch.from ? stretch.latest : null;
};
