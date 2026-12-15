// What the worker keeps in iii's state to pass every new message on at least once, and how a look
// changes it. Pure: events.ts syncs and raises, raising.ts writes.
//
// The homeserver's sync token says where the worker got to: everything before it has been taken.
// A look takes what the sync since that token answers, as far as there is room among those
// waiting; when it took everything, the token moves to the sync's next one, and otherwise stays, so
// the next look reads the same again and takes the rest (what it already took is known by its
// event_id, in `waiting` or `seen`). What was taken waits, with the number of raises that may have
// landed, until the hub answers that the engine took it. Every write counts one more in `seq`, so
// the record only grows: a copy that read it before another copy's write never matches it again.
import { Schema } from "effect";

/** How many given-up event ids the record keeps, newest last. */
const GIVEN_UP_KEPT = 100;
/** How many raised event ids the record keeps, to know them when a sync answers them again. */
const SEEN_KEPT = 2000;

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

/** A message a sync answered, as a look compares it with the record. */
export type Found = Omit<WaitingEvent, "attempts">;

/** How many writes a record has had; every write counts one more. */
const Seq = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

/** What the worker records, one key in its own state scope. */
export const Followed = Schema.Struct({
  given_up: Schema.Array(Schema.String),
  seen: Schema.Array(Schema.String),
  seq: Seq,
  since: Schema.String,
  version: Schema.Literal(1),
  waiting: Schema.Array(Waiting),
});
export type FollowedRecord = typeof Followed.Type;

/** The `seq` of a stored value this worker cannot read, where it still has one. */
export const seqOf = Schema.decodeUnknownOption(Schema.Struct({ seq: Seq }));

/** A new message's event id: its room and Matrix event id, each encoded. */
export const eventIdOf = (room: string, eventId: string) =>
  `new/${encodeURIComponent(room)}/${encodeURIComponent(eventId)}`;

/** A first record: the homeserver's token now, so what is already there is the starting point. */
export const startingPoint = (since: string): FollowedRecord => ({
  given_up: [],
  seen: [],
  seq: 0,
  since,
  version: 1,
  waiting: [],
});

/** What a sync answered that is neither taken before nor waiting, once each, in its order. */
export const newsOf = (record: FollowedRecord, read: readonly Found[]) => {
  const known = new Set([
    ...record.seen,
    ...record.given_up,
    ...record.waiting.map(({ event_id }) => event_id),
  ]);
  const news = new Map<string, Found>();
  for (const each of read) {
    if (!known.has(each.event_id) && !news.has(each.event_id)) {
      news.set(each.event_id, each);
    }
  }
  return [...news.values()];
};

/**
 * The record after a sync: `taken` waits; the token moves to `next` only when everything new was
 * taken, else it stays for the next look to read the same again.
 */
export const accept = (
  record: FollowedRecord,
  taken: readonly Found[],
  next: string,
  everything: boolean
): FollowedRecord => ({
  ...record,
  since: everything ? next : record.since,
  waiting: [
    ...record.waiting,
    ...taken.map((each) => ({ ...each, attempts: 0 })),
  ],
});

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

/** The record with one attempt claimed on `eventId`, which is about to be raised. */
export const claimOne = (
  record: FollowedRecord,
  eventId: string
): FollowedRecord => ({
  ...record,
  waiting: record.waiting.map((each) =>
    each.event_id === eventId ? { ...each, attempts: each.attempts + 1 } : each
  ),
});

/** How one raise went: the engine took it, surely did not, or may have. */
export type Raised = "took" | "refused" | "unknown";

/**
 * The record after one raise: what the engine took no longer waits and is seen, a refused raise
 * gives its claim back, and one that may have landed keeps it.
 */
export const settleOne = (
  record: FollowedRecord,
  eventId: string,
  raised: Raised
): FollowedRecord => {
  if (raised === "unknown") {
    return record;
  }
  if (raised === "took") {
    return {
      ...record,
      seen: [...record.seen, eventId].slice(-SEEN_KEPT),
      waiting: record.waiting.filter(({ event_id }) => event_id !== eventId),
    };
  }
  return {
    ...record,
    waiting: record.waiting.map((each) =>
      each.event_id === eventId
        ? { ...each, attempts: Math.max(0, each.attempts - 1) }
        : each
    ),
  };
};
