// What the worker keeps in iii's state to pass on every new message at least once, and how a
// look changes it. Pure: events.ts reads Beeper and the record, raises and writes.
//
// Beeper's search pages newest first. The record keeps a cursor (everything sent before it, less
// an overlap for messages stamped late, has been taken) and, while a busy stretch is worked
// through, the bounds of the stretches still to read, innermost last. A read that reaches the
// cursor within its page budget takes what is new, oldest first, as far as there is room among
// those waiting, and moves the cursor only past what it took. A read that does not reach it takes
// nothing and sets a nearer bound half way down what it read, so the next look reads the older
// part first and none of the stretch is skipped. What was taken waits in the record, with the
// number of looks that raised it, until the hub answers that the engine took it.
import { Schema } from "effect";

/** Each read starts this far before the cursor, so a message stamped late is not missed. */
export const OVERLAP_MS = 10_000;
/** How many given-up event ids the record keeps, newest last. */
const GIVEN_UP_KEPT = 100;

/** A new message taken, waiting until the engine took its event. Ids only, never what it says. */
export const Waiting = Schema.Struct({
  account: Schema.String,
  attempts: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  chat: Schema.String,
  event_id: Schema.String,
  from_me: Schema.Boolean,
  message_id: Schema.String,
  network: Schema.optionalKey(Schema.String),
  sent_at: Schema.String,
});
export type WaitingEvent = typeof Waiting.Type;

/** A message read now, as a look compares it with the record. */
export type Found = Omit<WaitingEvent, "attempts" | "network">;

const Seen = Schema.Struct({
  at: Schema.String,
  event_id: Schema.String,
});

/** What the worker records, one key in its own state scope. */
export const Followed = Schema.Struct({
  cursor: Schema.String,
  given_up: Schema.Array(Schema.String),
  seen: Schema.Array(Seen),
  until: Schema.Array(Schema.String),
  version: Schema.Literal(1),
  waiting: Schema.Array(Waiting),
});
export type FollowedRecord = typeof Followed.Type;

const iso = (ms: number) => new Date(ms).toISOString();
const timeOf = (at: string) => Date.parse(at);
const oldestFirst = (a: Found, b: Found) =>
  timeOf(a.sent_at) - timeOf(b.sent_at);

/** A new message's event id: its chat and id, each encoded, so no two messages share one. */
export const eventIdOf = (chat: string, message: string) =>
  `new/${encodeURIComponent(chat)}/${encodeURIComponent(message)}`;

/** The first record: the cursor at now, so what is already there is the starting point. */
export const startingPoint = (now: number): FollowedRecord => ({
  cursor: iso(now),
  given_up: [],
  seen: [],
  until: [],
  version: 1,
  waiting: [],
});

/** The stretch the next read covers. */
export const stretchOf = (record: FollowedRecord) => ({
  after: iso(timeOf(record.cursor) - OVERLAP_MS),
  before: record.until.at(-1),
});

/** What was read that is neither taken before nor waiting, once each, oldest first. */
export const newsOf = (record: FollowedRecord, read: readonly Found[]) => {
  const known = new Set([
    ...record.seen.map(({ event_id }) => event_id),
    ...record.waiting.map(({ event_id }) => event_id),
  ]);
  const news = new Map<string, Found>();
  for (const each of read) {
    if (!known.has(each.event_id) && !news.has(each.event_id)) {
      news.set(each.event_id, each);
    }
  }
  return [...news.values()].toSorted(oldestFirst);
};

/**
 * A read that stopped at its page budget before the cursor: a nearer bound, half way down what it
 * read, so the part above it fits in one read once the part below is done. None when no bound lies
 * strictly between the cursor and the current one (every message read at the same time).
 */
export const narrowed = (
  record: FollowedRecord,
  read: readonly Found[]
): FollowedRecord | undefined => {
  const times = read
    .flatMap(({ sent_at }) => {
      const at = timeOf(sent_at);
      return Number.isFinite(at) ? [at] : [];
    })
    .toSorted((a, b) => b - a);
  const middle = times[Math.floor(times.length / 2)];
  const bound = record.until.at(-1);
  const upper = bound === undefined ? Number.POSITIVE_INFINITY : timeOf(bound);
  if (
    middle === undefined ||
    middle >= upper ||
    middle <= timeOf(record.cursor)
  ) {
    return undefined;
  }
  return { ...record, until: [...record.until, iso(middle)] };
};

/**
 * The record after a read of the whole stretch: `taken` (oldest first, as many of the news as
 * there was room for) waits. When every news was taken, the cursor moves to the newest time read,
 * or the stretch's bound, and the stretch is done; otherwise only past the last one taken.
 */
export const accept = (
  record: FollowedRecord,
  read: readonly Found[],
  taken: readonly WaitingEvent[],
  everything: boolean
): FollowedRecord => {
  const bound = record.until.at(-1);
  const reached = everything
    ? [
        ...read.map(({ sent_at }) => timeOf(sent_at)),
        bound === undefined ? Number.NEGATIVE_INFINITY : timeOf(bound),
      ]
    : taken.map(({ sent_at }) => timeOf(sent_at));
  const cursor = Math.max(
    timeOf(record.cursor),
    ...reached.filter((each) => !Number.isNaN(each))
  );
  // A read starts an overlap before the cursor, so nothing older comes back to be told apart.
  const oldest = cursor - 2 * OVERLAP_MS;
  const seen = [
    ...record.seen,
    ...taken.map(({ event_id, sent_at }) => ({ at: sent_at, event_id })),
  ].filter(({ at }) => !(timeOf(at) < oldest));
  return {
    ...record,
    cursor: iso(cursor),
    seen,
    until: everything ? record.until.slice(0, -1) : record.until,
    waiting: [...record.waiting, ...taken],
  };
};

/** Those raised `attempts` times without an answer are given up; the rest stay. */
export const giveUp = (record: FollowedRecord, attempts: number) => {
  const given = record.waiting
    .filter((each) => each.attempts >= attempts)
    .map(({ event_id }) => event_id);
  return {
    given,
    record: {
      ...record,
      given_up: [...record.given_up, ...given].slice(-GIVEN_UP_KEPT),
      waiting: record.waiting.filter((each) => each.attempts < attempts),
    },
  };
};

/** Every waiting event counts one more attempt, before it is raised. */
export const counted = (record: FollowedRecord): FollowedRecord => ({
  ...record,
  waiting: record.waiting.map((each) => ({
    ...each,
    attempts: each.attempts + 1,
  })),
});

/**
 * After raising: what the engine took no longer waits; what it surely did not take, or was not
 * raised at all, gets its attempt back.
 */
export const settled = (
  record: FollowedRecord,
  took: ReadonlySet<string>,
  givenBack: ReadonlySet<string>
): FollowedRecord => ({
  ...record,
  waiting: record.waiting
    .filter(({ event_id }) => !took.has(event_id))
    .map((each) =>
      givenBack.has(each.event_id)
        ? { ...each, attempts: Math.max(0, each.attempts - 1) }
        : each
    ),
});
