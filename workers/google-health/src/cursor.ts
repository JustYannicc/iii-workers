// Where google-health::health::pull stands, as the opaque cursor the health layer keeps: one
// state per Google account, and the account the pull is on. A pull answers for one account at a
// time (pull.ts says in which order). The pull asks for no change notifications (Google sends them
// only to a public HTTPS endpoint, which the engine does not have), so for each account two things
// go on side by side:
// - a pass reads days again in full, one day at a time, every data type in turn, and declares
//   each type whose day came whole in one answer as `complete`, so what Google deleted is deleted
//   too. A pass reaches back to where the last one ended (`through`), however long ago that was,
//   and at least the last `rereadDays` days; once a day it reaches back `lateDays`, for data a
//   tracker uploads late;
// - the backfill walks each type back through history from the first pass's first day
//   (`frontier`), newest first, with no lower bound, so empty stretches cost nothing: the next
//   page simply starts at the next older point. A type with nothing older is done.
import { Schema } from "effect";

import { addDays } from "./points.ts";

const Day = Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/u));

const Cursor = Schema.Struct({
  /** Per data type still backfilling: read below `before`, or on from `token`. */
  back: Schema.Record(
    Schema.String,
    Schema.Struct({ before: Day, token: Schema.optionalKey(Schema.String) })
  ),
  /** Data types whose backfill is done. */
  done: Schema.Array(Schema.String),
  /** The day the backfill starts below: the first pass's first day. */
  frontier: Day,
  /** When a pass last reached back `lateDays`. */
  lateAt: Schema.optionalKey(Schema.Finite),
  /** The oldest day any backfilled point was on, where total calories stop. */
  oldest: Schema.optionalKey(Day),
  /**
   * The pass in progress: its days, the day and step it is on (newest day first), and Google's
   * page token within that day's read of the step's type.
   */
  pass: Schema.optionalKey(
    Schema.Struct({
      day: Day,
      from: Day,
      step: Schema.Int,
      to: Day,
      token: Schema.optionalKey(Schema.String),
    })
  ),
  /** When the last pass finished. */
  passedAt: Schema.optionalKey(Schema.Finite),
  /** The last day the last finished pass read whole: the next pass starts there at the latest. */
  through: Day,
});

const Cursors = Schema.Struct({
  /** Each account's state, by the account's name in connect. */
  accounts: Schema.Record(Schema.String, Cursor),
  /** The account the next pull goes on with; the first account when left out. */
  at: Schema.optionalKey(Schema.String),
  v: Schema.Literal(3),
});

/** A cursor as the pull works on it: changed in place, written back at the end. */
export interface State {
  back: Record<string, { before: string; token?: string }>;
  done: string[];
  frontier: string;
  lateAt?: number;
  oldest?: string;
  pass?: {
    day: string;
    from: string;
    step: number;
    to: string;
    token?: string;
  };
  passedAt?: number;
  through: string;
}

const decode = Schema.decodeUnknownOption(Schema.fromJsonString(Cursors));

/** Every account's state, and the account the pull is on. */
export interface States {
  readonly accounts: Record<string, State>;
  at?: string;
}

const stateOf = (read: typeof Cursor.Type): State => {
  const { back, done, frontier, lateAt, oldest, pass, passedAt, through } =
    read;
  const state: State = {
    back: Object.fromEntries(
      Object.entries(back).map(([type, at]) => [type, { ...at }])
    ),
    done: [...done],
    frontier,
    through,
  };
  if (lateAt !== undefined) {
    state.lateAt = lateAt;
  }
  if (oldest !== undefined) {
    state.oldest = oldest;
  }
  if (pass !== undefined) {
    state.pass = { ...pass };
  }
  if (passedAt !== undefined) {
    state.passedAt = passedAt;
  }
  return state;
};

/** The states a cursor holds; undefined for none, or one this version cannot read. */
export const readCursor = (cursor: string | undefined): States | undefined => {
  if (cursor === undefined || cursor === "") {
    return undefined;
  }
  const read = decode(cursor);
  if (read._tag === "None") {
    return undefined;
  }
  const { accounts, at } = read.value;
  const states: States = {
    accounts: Object.fromEntries(
      Object.entries(accounts).map(([name, state]) => [name, stateOf(state)])
    ),
  };
  if (at !== undefined) {
    states.at = at;
  }
  return states;
};

export const writeCursor = (states: States): string =>
  JSON.stringify({ v: 3, ...states });

/** How many recent days a pass reads: the last `rereadDays`, or `lateDays` when it reaches back. */
export interface Reach {
  readonly rereadDays: number;
  readonly lateDays: number;
}

/**
 * The days of a new pass: from where the last pass ended (`through`), or the last `rereadDays`
 * (`lateDays` when `late`) when that is earlier, up to tomorrow (UTC, so a person east of it is
 * covered). No lower bound: after a long pause every day in between is read.
 */
export const passDays = (
  today: string,
  reach: Reach,
  through: string | undefined,
  late: boolean
) => {
  const days = late
    ? Math.max(reach.rereadDays, reach.lateDays)
    : reach.rereadDays;
  const recent = addDays(today, 1 - days);
  const from = through !== undefined && through < recent ? through : recent;
  return { from, to: addDays(today, 1) };
};

/** A cursor for an account read for the first time: its first pass reaches back `lateDays`. */
export const fresh = (today: string, reach: Reach): State => {
  const { from } = passDays(today, reach, undefined, true);
  return { back: {}, done: [], frontier: from, through: from };
};
