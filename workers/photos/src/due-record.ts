// What happens to a library's record as its photos::on-added events are put on the due list,
// counted, raised and given up: pure changes, which due.ts writes by compare-and-set. The rule
// they keep is in due.ts.
import { REMEMBERED, unwritten } from "./watch-record.ts";
import type { Due, SeenRecord } from "./watch-record.ts";

/**
 * How long after a raise was counted it is taken to have ended though no end was recorded: the
 * copy that sent it stopped. Well past the longest a batch can take: its count and its end are
 * at most 20 compare-and-sets of three 5-second state calls each, its raises 20 seconds.
 */
export const LEASE_MS = 600_000;

/** What became of one raise. */
export type Outcome = "delivered" | "refused" | "uncertain";

/** What an event says, before any raise of it is counted. */
export type Event = Pick<Due, "added_by" | "at" | "event_id" | "source">;

/** Notes ids as raised by photos::add (or given up on): a look never raises them again. */
export const noteAdded = (added: readonly string[], ids: readonly string[]) => [
  ...ids,
  ...added.filter((id) => !ids.includes(id)).slice(0, REMEMBERED - ids.length),
];

/** An event put on the due list: no raise counted yet. */
export const waiting = (event: Event): Due => ({
  ...event,
  attempts: 0,
  raised_at: null,
  raising: 0,
});

/** Whether an event is given up: raised raiseAttempts times, none of them still out. */
const spent = (each: Due, raiseAttempts: number, now: number) =>
  each.attempts >= raiseAttempts &&
  (each.raising === 0 ||
    each.raised_at === null ||
    now - Date.parse(each.raised_at) >= LEASE_MS);

/** The due list split into the events given up and those kept. */
export const givingUp = (
  due: readonly Due[],
  raiseAttempts: number,
  now: number
) => ({
  givenUp: due.filter((each) => spent(each, raiseAttempts, now)),
  kept: due.filter((each) => !spent(each, raiseAttempts, now)),
});

/**
 * The record without what was given up: those of photos::add are noted as added, so no look
 * raises them; those of a look are already among the photos it listed.
 */
export const withoutGivenUp = (
  record: SeenRecord,
  givenUp: readonly Due[]
) => ({
  ...record,
  added: noteAdded(
    record.added,
    givenUp.flatMap((each) => (each.source === "add" ? [each.event_id] : []))
  ),
});

/** The due list with one event changed (or, given none, taken off). */
const replaced = (due: readonly Due[], eventId: string, next: Due[]) =>
  due.flatMap((each) => (each.event_id === eventId ? next : [each]));

/**
 * The record once a raise is known: delivered, the event leaves the due list (one of photos::add
 * is noted as added); refused, it gets its count back; uncertain, it keeps it. Either way the
 * raise is no longer out. An event another copy took off the list meanwhile is left off.
 */
const settleOne = (
  record: SeenRecord,
  eventId: string,
  outcome: Outcome
): SeenRecord => {
  const entry = record.due.find((each) => each.event_id === eventId);
  if (entry === undefined) {
    return record;
  }
  if (outcome === "delivered") {
    return {
      ...record,
      added:
        entry.source === "add"
          ? noteAdded(record.added, [eventId])
          : record.added,
      due: replaced(record.due, eventId, []),
    };
  }
  const ended = { ...entry, raising: Math.max(0, entry.raising - 1) };
  return {
    ...record,
    due: replaced(record.due, eventId, [
      outcome === "refused"
        ? { ...ended, attempts: Math.max(0, ended.attempts - 1) }
        : ended,
    ]),
  };
};

/** The record once a batch of raises is known. */
export const settle = (
  record: SeenRecord,
  outcomes: ReadonlyMap<string, Outcome>
) => {
  let settled = record;
  for (const [eventId, outcome] of outcomes) {
    settled = settleOne(settled, eventId, outcome);
  }
  return settled;
};

/**
 * One more raise counted and marked out for each of `ids` still due below raiseAttempts, stamped
 * with when (`now`): the events to send. Those no longer due, or at raiseAttempts, are not sent.
 */
export const counted = (
  current: SeenRecord | undefined,
  ids: readonly string[],
  raiseAttempts: number,
  now: number
) => {
  const wanted = new Set(ids);
  const out = new Map(
    (current?.due ?? [])
      .filter(
        (each) => wanted.has(each.event_id) && each.attempts < raiseAttempts
      )
      .map((each): [string, Due] => [
        each.event_id,
        {
          ...each,
          attempts: each.attempts + 1,
          raised_at: new Date(now).toISOString(),
          raising: each.raising + 1,
        },
      ])
  );
  return {
    next:
      current === undefined || out.size === 0
        ? undefined
        : {
            ...current,
            due: current.due.map((each) => out.get(each.event_id) ?? each),
          },
    result: {
      due: new Set(current?.due.map((each) => each.event_id)),
      sent: [...out.values()],
    },
  };
};

/** photos::add's event put on the due list; one a look put there first keeps its count. */
export const put = (
  current: SeenRecord | undefined,
  event: Event,
  maxDue: number
) => {
  const base = current ?? unwritten;
  const found = base.due.find((each) => each.event_id === event.event_id);
  if (found !== undefined) {
    const mine = { ...found, added_by: event.added_by, source: "add" as const };
    return {
      next: { ...base, due: replaced(base.due, event.event_id, [mine]) },
      result: "due" as const,
    };
  }
  return base.due.length >= maxDue
    ? { next: undefined, result: "full" as const }
    : {
        next: { ...base, due: [...base.due, waiting(event)] },
        result: "due" as const,
      };
};
