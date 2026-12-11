// Where google-health::health::pull stands, as the opaque cursor the health layer keeps.
//
// Google Health has no change feed, so two things go on side by side:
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
  v: Schema.Literal(2),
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

const decode = Schema.decodeUnknownOption(Schema.fromJsonString(Cursor));

/** The state a cursor holds; undefined for none, or one this version cannot read. */
export const readCursor = (cursor: string | undefined): State | undefined => {
  if (cursor === undefined || cursor === "") {
    return undefined;
  }
  const read = decode(cursor);
  if (read._tag === "None") {
    return undefined;
  }
  const { back, done, frontier, lateAt, oldest, pass, passedAt, through } =
    read.value;
  return {
    back: Object.fromEntries(
      Object.entries(back).map(([type, at]) => [type, { ...at }])
    ),
    done: [...done],
    frontier,
    through,
    ...(lateAt === undefined ? {} : { lateAt }),
    ...(oldest === undefined ? {} : { oldest }),
    ...(pass === undefined ? {} : { pass: { ...pass } }),
    ...(passedAt === undefined ? {} : { passedAt }),
  };
};

export const writeCursor = (state: State): string =>
  JSON.stringify({ v: 2, ...state });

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
