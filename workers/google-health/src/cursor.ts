// Where google-health::health::pull stands, as the opaque cursor the health layer keeps.
//
// Google Health has no change feed, so two things go on side by side:
// - a pass reads the recent days again in full, every data type in turn, and declares each type
//   whose days came whole in one answer as `complete`, so what Google deleted is deleted too;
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
  /** The last pass that finished: when, and its last day. */
  last: Schema.optionalKey(Schema.Struct({ at: Schema.Finite, to: Day })),
  /** The oldest day any backfilled point was on, where total calories stop. */
  oldest: Schema.optionalKey(Day),
  /** The pass in progress: its days, the step it is on, and Google's page token or the next roll-up day. */
  pass: Schema.optionalKey(
    Schema.Struct({
      from: Day,
      step: Schema.Int,
      to: Day,
      token: Schema.optionalKey(Schema.String),
    })
  ),
  v: Schema.Literal(1),
});

/** A cursor as the pull works on it: changed in place, written back at the end. */
export interface State {
  back: Record<string, { before: string; token?: string }>;
  done: string[];
  frontier: string;
  last?: { at: number; to: string };
  oldest?: string;
  pass?: { from: string; step: number; to: string; token?: string };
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
  const { back, done, frontier, last, oldest, pass } = read.value;
  return {
    back: Object.fromEntries(
      Object.entries(back).map(([type, at]) => [type, { ...at }])
    ),
    done: [...done],
    frontier,
    ...(last === undefined ? {} : { last: { ...last } }),
    ...(oldest === undefined ? {} : { oldest }),
    ...(pass === undefined ? {} : { pass: { ...pass } }),
  };
};

export const writeCursor = (state: State): string =>
  JSON.stringify({ v: 1, ...state });

/** Days a pass reaches back for its first day, beyond `rereadDays`, after a long pause. */
const MOST_CATCH_UP = 30;

/**
 * The days of a new pass: the last `days` up to tomorrow (UTC, so a person east of it is
 * covered), reaching back to where the last pass ended when that is earlier, by at most 30 days.
 */
export const passDays = (today: string, days: number, last?: string) => {
  const recent = addDays(today, 1 - days);
  const floor = addDays(today, -MOST_CATCH_UP);
  const from = last !== undefined && last < recent ? last : recent;
  return { from: from < floor ? floor : from, to: addDays(today, 1) };
};

/** A cursor for an account read for the first time. */
export const fresh = (today: string, days: number): State => {
  const { from } = passDays(today, days);
  return { back: {}, done: [], frontier: from };
};
