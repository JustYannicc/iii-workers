/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Where a health pull stopped, as the opaque string the layer keeps. It holds watermarks, page
// offsets and the ids and dates of nights still waiting for their stages: no measured value.
import { Schema } from "effect";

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

const Cursor = Schema.Struct({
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
  v: Schema.Literal(1),
});
export type Cursor = typeof Cursor.Type;

const fresh = (backfillFrom: string): Cursor => {
  const start: Sweep =
    backfillFrom === "" ? { since: 0 } : { from: backfillFrom };
  return {
    nights: [],
    sweeps: { activity: start, meas: start, sleep: start, workouts: start },
    v: 1,
  };
};

const decode = Schema.decodeUnknownOption(Cursor);

/**
 * The cursor a pull starts from. None, or one this worker cannot read (written by an older
 * version), starts from the beginning: handing records in again only updates them.
 */
export const readCursor = (
  cursor: string | undefined,
  backfillFrom: string
): {
  readonly cursor: Cursor;
  readonly from: "start" | "cursor" | "unreadable";
} => {
  if (cursor === undefined || cursor === "") {
    return { cursor: fresh(backfillFrom), from: "start" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(cursor);
  } catch {
    return { cursor: fresh(backfillFrom), from: "unreadable" };
  }
  const read = decode(parsed);
  return read._tag === "Some"
    ? { cursor: read.value, from: "cursor" }
    : { cursor: fresh(backfillFrom), from: "unreadable" };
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
): Sweep =>
  page.more && page.offset !== undefined
    ? {
        ...(sweep.from === undefined ? {} : { from: sweep.from }),
        ...(sweep.since === undefined ? {} : { since: sweep.since }),
        offset: page.offset,
        started,
      }
    : { since: Math.max(0, started - OVERLAP_SECONDS) };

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
