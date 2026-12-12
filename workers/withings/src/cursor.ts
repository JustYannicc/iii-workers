/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Where a health pull stopped, as the opaque string the layer keeps: for each connected account
// its watermarks, page offsets and the ids and dates of nights still waiting for their stages,
// and which accounts this round has still to answer for. No measured value.
import { Schema } from "effect";
import type { Types } from "effect";

/**
 * One endpoint's sweep through what changed. `since` is the `lastupdate` it asks from; `from`, in
 * its place, a first pull that starts at a day (the backfillFrom setting). `offset` is the next
 * page of a sweep under way, and `started` when that sweep began, by Withings' clock where it
 * says. `skip` is how many records of that page earlier pulls handed in already, for a page
 * larger than one pull's answer: the next pull asks for the same page and goes on from there.
 */
const Sweep = Schema.Struct({
  from: Schema.optionalKey(Schema.String),
  offset: Schema.optionalKey(Schema.Finite),
  since: Schema.optionalKey(Schema.Finite),
  skip: Schema.optionalKey(Schema.Int),
  started: Schema.optionalKey(Schema.Finite),
});
export type Sweep = typeof Sweep.Type;

export const SWEEPS = ["meas", "activity", "workouts", "sleep"] as const;
export type SweepKind = (typeof SWEEPS)[number];

/** Where one account's pull stopped. */
const Place = Schema.Struct({
  // Nights (summary id, its date) whose summary changed and whose stages are not read yet.
  nights: Schema.Array(Schema.Tuple([Schema.Finite, Schema.String])),
  sweeps: Schema.Struct({
    activity: Sweep,
    meas: Sweep,
    sleep: Sweep,
    workouts: Sweep,
  }),
  // Which sweep reads first next time, so a small budget reaches every sweep in turn.
  turn: Schema.optionalKey(Schema.Int),
});
export type Place = typeof Place.Type;

const Cursor = Schema.Struct({
  // Each account's place, by connect's name for it.
  accounts: Schema.Record(Schema.String, Place),
  // The accounts still to answer for in this round, next first. Empty: a new round begins.
  round: Schema.Array(Schema.String),
  v: Schema.Literal(1),
});
export type Cursor = typeof Cursor.Type;

const EMPTY: Cursor = { accounts: {}, round: [], v: 1 };

/** Where an account starts that has never been pulled. */
export const freshPlace = (backfillFrom: string): Place => {
  const start: Sweep =
    backfillFrom === "" ? { since: 0 } : { from: backfillFrom };
  return {
    nights: [],
    sweeps: { activity: start, meas: start, sleep: start, workouts: start },
  };
};

const decode = Schema.decodeUnknownOption(Cursor);

/**
 * The cursor a pull starts from. None, or one this worker cannot read (written by an older
 * version), starts from the beginning: handing records in again only updates them.
 */
export interface ReadCursor {
  readonly cursor: Cursor;
  readonly from: "start" | "cursor" | "unreadable";
}

export const readCursor = (cursor: string | undefined): ReadCursor => {
  if (cursor === undefined || cursor === "") {
    return { cursor: EMPTY, from: "start" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(cursor);
  } catch {
    return { cursor: EMPTY, from: "unreadable" };
  }
  const read = decode(parsed);
  return read._tag === "Some"
    ? { cursor: read.value, from: "cursor" }
    : { cursor: EMPTY, from: "unreadable" };
};

/**
 * The account this pull answers for, of those connect has signed in (names in order): the next
 * of the round, or the first of a new round once every account has had its turn. An account
 * connect no longer has is dropped.
 */
export const nextAccount = (
  cursor: Cursor,
  connected: readonly string[]
):
  | { readonly account: string; readonly round: readonly string[] }
  | undefined => {
  const left = cursor.round.filter((name) => connected.includes(name));
  const round = left.length === 0 ? connected : left;
  const [account] = round;
  return account === undefined ? undefined : { account, round };
};

/**
 * The cursor after answering for `account` from its round: an account with more goes to the end
 * of the round, so a long history of one never holds the others back; one that is done leaves
 * the round. Accounts connect no longer has are forgotten.
 */
export const afterAnswer = (
  cursor: Cursor,
  connected: readonly string[],
  answered: { readonly account: string; readonly round: readonly string[] },
  place: Place,
  more: boolean
): Cursor => {
  const rest = answered.round.slice(1);
  return {
    accounts: Object.fromEntries(
      Object.entries({ ...cursor.accounts, [answered.account]: place }).filter(
        ([name]) => connected.includes(name)
      )
    ),
    round: more ? [...rest, answered.account] : rest,
    v: 1,
  };
};

export const writeCursor = (cursor: Cursor): string => JSON.stringify(cursor);

/** The sweeps in the order this pull reads them, starting at its turn. */
export const inTurn = (turn: number | undefined): SweepKind[] => {
  const first = (turn ?? 0) % SWEEPS.length;
  return [...SWEEPS.slice(first), ...SWEEPS.slice(0, first)];
};

/** Whether a sweep has caught up: it asks only for what changed since a watermark. */
export const caughtUp = (sweep: Sweep): boolean =>
  sweep.from === undefined &&
  sweep.offset === undefined &&
  sweep.skip === undefined;

// How far a new watermark reaches back before the sweep began: what changed while it paged is
// read again rather than missed.
const OVERLAP_SECONDS = 600;

/** The sweep after a page handed in whole: on to the next page, or caught up with a new watermark. */
export const nextSweep = (
  sweep: Sweep,
  page: { readonly more: boolean; readonly offset: number | undefined },
  started: number
): Sweep => {
  if (!page.more || page.offset === undefined) {
    return { since: Math.max(0, started - OVERLAP_SECONDS) };
  }
  const next: Types.Mutable<Sweep> = {};
  if (sweep.from !== undefined) {
    next.from = sweep.from;
  }
  if (sweep.since !== undefined) {
    next.since = sweep.since;
  }
  next.offset = page.offset;
  next.started = started;
  return next;
};

/** The same page again next time, its first `skip` records already handed in. */
export const partSweep = (
  sweep: Sweep,
  skip: number,
  started: number
): Sweep => ({
  ...sweep,
  skip,
  started,
});
