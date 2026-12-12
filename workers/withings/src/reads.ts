// One page of each of the four things a health pull reads, by what changed since a watermark or
// by days, already in the layer's shapes; and one night's sleep states. Each costs one request.
import { Effect } from "effect";
import type { HealthRecord } from "health/contracts";

import {
  ACTIVITY_FIELDS,
  Getactivity,
  Getmeas,
  Getsummary,
  Getworkouts,
  moreOf,
  SLEEP_FIELDS,
  SleepGet,
  WORKOUT_FIELDS,
} from "./answers.ts";
import type { SleepSegment, SleepSummary } from "./answers.ts";
import {
  ask,
  GETACTIVITY,
  GETMEAS,
  GETSUMMARY,
  GETWORKOUTS,
  SLEEPGET,
} from "./api.ts";
import type { Endpoint } from "./api.ts";
import { LAYER_MEASURE_TYPES } from "./catalog.ts";
import type { SweepKind } from "./cursor.ts";
import { dailyOf, samplesOf, workoutOf } from "./mapping.ts";
import type { Dropped } from "./mapping.ts";
import { piecesOf } from "./time.ts";

/** What to read: what changed since a watermark, or what happened in some days. */
export type Range =
  | { readonly since: number }
  | {
      /** The days, for the endpoints that take days. */
      readonly from: string;
      readonly to: string;
      /** The same span in unix seconds, for Getmeas, which takes moments. */
      readonly start: number;
      readonly end: number;
    };

export interface Page {
  readonly records: readonly HealthRecord[];
  /** Sleep summaries: they become records once their stages are read. */
  readonly nights: readonly SleepSummary[];
  readonly more: boolean;
  readonly offset: number | undefined;
  /** Withings' clock when it answered, where it says. */
  readonly servertime: number | undefined;
  /** What the page held that the layer has no place for, counted by why. */
  readonly dropped: ReadonlyMap<string, number>;
}

export const ENDPOINTS: Readonly<Record<SweepKind, Endpoint>> = {
  activity: GETACTIVITY,
  meas: GETMEAS,
  sleep: GETSUMMARY,
  workouts: GETWORKOUTS,
};

const byDays = (range: Range) =>
  "since" in range
    ? { lastupdate: range.since }
    : { enddateymd: range.to, startdateymd: range.from };

const paging = (
  more: boolean | number | null | undefined,
  offset: number | null | undefined
) => ({
  more: moreOf(more),
  offset: offset ?? undefined,
});

const empty = { nights: [], records: [], servertime: undefined };

type Asked = ReturnType<typeof ask<unknown>>;
type ReadFailure = Effect.Error<Asked>;
type ReadNeeds = Effect.Services<Asked>;

/** One page of one kind. */
export const readPage = (
  account: string | undefined,
  kind: SweepKind,
  range: Range,
  offset: number | undefined
): Effect.Effect<Page, ReadFailure, ReadNeeds> => {
  const dropped: Dropped = new Map();
  switch (kind) {
    case "meas": {
      return ask(
        account,
        GETMEAS,
        {
          category: 1,
          meastypes: LAYER_MEASURE_TYPES,
          offset,
          ...("since" in range
            ? { lastupdate: range.since }
            : { enddate: range.end, startdate: range.start }),
        },
        Getmeas
      ).pipe(
        Effect.map((body) => ({
          ...paging(body.more, body.offset),
          dropped,
          nights: [],
          records: body.measuregrps.flatMap((group) =>
            samplesOf(group, body.timezone, dropped)
          ),
          servertime: body.updatetime ?? undefined,
        }))
      );
    }
    case "activity": {
      return ask(
        account,
        GETACTIVITY,
        { data_fields: ACTIVITY_FIELDS, offset, ...byDays(range) },
        Getactivity
      ).pipe(
        Effect.map((body) => ({
          ...empty,
          ...paging(body.more, body.offset),
          dropped,
          records: body.activities.flatMap((day) => dailyOf(day, dropped)),
        }))
      );
    }
    case "workouts": {
      return ask(
        account,
        GETWORKOUTS,
        { data_fields: WORKOUT_FIELDS, offset, ...byDays(range) },
        Getworkouts
      ).pipe(
        Effect.map((body) => ({
          ...empty,
          ...paging(body.more, body.offset),
          dropped,
          records: body.series.map(workoutOf),
        }))
      );
    }
    case "sleep": {
      return ask(
        account,
        GETSUMMARY,
        { data_fields: SLEEP_FIELDS, offset, ...byDays(range) },
        Getsummary
      ).pipe(
        Effect.map((body) => ({
          ...empty,
          ...paging(body.more, body.offset),
          dropped,
          nights: body.series,
        }))
      );
    }
    default: {
      return kind satisfies never;
    }
  }
};

type Segments =
  | readonly SleepSegment[]
  | Readonly<Record<string, SleepSegment>>
  | readonly [];

const isList = (series: Segments): series is readonly SleepSegment[] =>
  Array.isArray(series);

// Real answers send a list of segments; the spec, an object of them.
const segmentsOf = (series: Segments): readonly SleepSegment[] =>
  isList(series) ? series : Object.values(series);

/** Sleep Get's states between two moments, at most 24 hours. */
export const readSegments = (
  account: string | undefined,
  start: number,
  end: number,
  fields?: string
) =>
  ask(
    account,
    SLEEPGET,
    { data_fields: fields, enddate: end, startdate: start },
    SleepGet
  ).pipe(Effect.map(({ series }) => segmentsOf(series)));

/** The pieces of a night Sleep Get is asked for: a night longer than 24 hours takes two. */
export const piecesOfNight = (summary: SleepSummary) =>
  piecesOf(summary.startdate, summary.enddate);
