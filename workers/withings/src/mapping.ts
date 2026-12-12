// Withings' records in the health layer's shapes. Withings is metric throughout, so every value
// is already in its kind's own unit and no `unit` is given.
import type { Types } from "effect";
import type {
  DailyRecord,
  Kind,
  SampleRecord,
  SleepRecord,
  Stage,
  WorkoutRecord,
} from "health/contracts";

import type {
  ActivityDay,
  MeasureGroup,
  SleepSegment,
  SleepSummary,
  Workout,
} from "./answers.ts";
import { numbersOf } from "./answers.ts";
import { activityOf, deviceOf, MEASURE_TYPES, stageOf } from "./catalog.ts";
import { instantOf, isDate, zoneOf } from "./time.ts";

/** A measure's real value: `value × 10^unit`, divided where that is exact. */
export const decodeMeasure = (value: number, unit: number): number =>
  unit < 0 ? value / 10 ** -unit : value * 10 ** unit;

// A group the device could not tell was this person's (someone else on the scale).
const AMBIGUOUS = 1;

/**
 * What a pull read and left out of the layer, counted by why: a code and a count, never a value.
 * `meas_unattributed` (a group someone else may have made), `meas_type_<code>` (a measure type the
 * layer has no kind for), `sleep_state_<code>` (a sleep state the layer has no stage for),
 * `sleep_span_empty` (a segment that ends where it starts), `activity_date` (a day that is no date).
 */
export type Dropped = Map<string, number>;

/** Counts one more left out for `code`. */
export const drop = (dropped: Dropped, code: string, count = 1): void => {
  dropped.set(code, (dropped.get(code) ?? 0) + count);
};

/** Adds one tally of what was left out to another. */
export const dropAll = (into: Dropped, from: ReadonlyMap<string, number>) => {
  for (const [code, count] of from) {
    drop(into, code, count);
  }
};

/** A measure group's readings the layer has kinds for, one sample each. */
export const samplesOf = (
  group: MeasureGroup,
  zone: string | null | undefined,
  dropped: Dropped
): SampleRecord[] => {
  if (group.attrib === AMBIGUOUS) {
    drop(dropped, "meas_unattributed");
    return [];
  }
  return group.measures.flatMap((measure) => {
    const kind = MEASURE_TYPES.get(measure.type)?.kind;
    if (kind === undefined) {
      drop(dropped, `meas_type_${measure.type}`);
    }
    return kind === undefined
      ? []
      : [
          {
            key: `meas/${group.grpid}/${measure.type}`,
            kind,
            origin: { device: deviceOf(group.model, group.model_id) },
            start: instantOf(group.date),
            type: "sample" as const,
            value: decodeMeasure(measure.value, measure.unit),
            ...zoneOf(zone),
          },
        ];
  });
};

const given = (value: number | null | undefined): value is number =>
  value !== null && value !== undefined;

// Withings counts moderate and intense activity in seconds; the layer counts active minutes.
const minutesActive = (day: ActivityDay) =>
  given(day.moderate) || given(day.intense)
    ? ((day.moderate ?? 0) + (day.intense ?? 0)) / 60
    : undefined;

/** A day of activity as the layer's daily records, one per kind Withings counted. */
export const dailyOf = (day: ActivityDay, dropped: Dropped): DailyRecord[] => {
  if (!isDate(day.date)) {
    drop(dropped, "activity_date");
    return [];
  }
  const values: readonly (readonly [Kind, number | null | undefined])[] = [
    ["steps", day.steps],
    ["distance", day.distance],
    ["floors", day.elevation],
    ["active_energy", day.calories],
    ["total_energy", day.totalcalories],
    ["active_minutes", minutesActive(day)],
  ];
  const device = deviceOf(day.model, day.model_id ?? day.modelid);
  return values.flatMap(([kind, value]) =>
    value === null || value === undefined || !Number.isFinite(value)
      ? []
      : [
          {
            date: day.date,
            kind,
            origin: { device },
            type: "daily" as const,
            value,
          },
        ]
  );
};

const DURATIONS: readonly (readonly [Stage, string])[] = [
  ["awake", "wakeupduration"],
  ["light", "lightsleepduration"],
  ["deep", "deepsleepduration"],
  ["rem", "remsleepduration"],
];

/**
 * Seconds per stage as Withings counts them. A night Withings got from another app may have
 * only `asleepduration`, with light, deep and REM absent: that is time asleep, unstaged.
 */
const stageSecondsOf = (details: Readonly<Record<string, number>>) => {
  const counted = DURATIONS.flatMap(([stage, field]) =>
    details[field] === undefined ? [] : [[stage, details[field]] as const]
  );
  const staged = counted.some(([stage]) => stage !== "awake");
  const asleep = details.asleepduration;
  return staged || asleep === undefined
    ? counted
    : [...counted, ["asleep", asleep] as const];
};

/** Why a segment is left out of the layer's spans, if it is. */
const leftOut = (segment: SleepSegment) => {
  if (stageOf(segment.state) === undefined) {
    return `sleep_state_${segment.state}`;
  }
  return segment.enddate <= segment.startdate ? "sleep_span_empty" : undefined;
};

/** Sleep Get's segments as the layer's spans, in order; what it cannot place is counted. */
export const stagesOf = (segments: readonly SleepSegment[], dropped: Dropped) =>
  segments
    .flatMap((segment) => {
      const stage = stageOf(segment.state);
      const why = leftOut(segment);
      if (why !== undefined) {
        drop(dropped, why);
      }
      return stage === undefined || why !== undefined
        ? []
        : [{ end: segment.enddate, stage, start: segment.startdate }];
    })
    .toSorted((a, b) => a.start - b.start)
    .map(({ end, stage, start }) => ({
      end: instantOf(end),
      stage,
      start: instantOf(start),
    }));

/** A night's summary, with its stages when they were read, as the layer's sleep record. */
export const sleepOf = (
  summary: SleepSummary,
  segments: readonly SleepSegment[],
  dropped: Dropped = new Map()
): SleepRecord => {
  const details = numbersOf(summary.data);
  const counted = stageSecondsOf(details);
  const score = details.sleep_score;
  const sleep: Types.Mutable<SleepRecord> = {
    details,
    end: instantOf(summary.enddate),
    key: `sleep/${summary.id}`,
    origin: { device: deviceOf(summary.model, summary.model_id) },
    stages: stagesOf(segments, dropped),
    start: instantOf(summary.startdate),
    type: "sleep",
  };
  if (score !== undefined) {
    sleep.score = score;
  }
  if (counted.length > 0) {
    sleep.stage_seconds = Object.fromEntries(counted);
  }
  return { ...sleep, ...zoneOf(summary.timezone) };
};

/** A workout as the layer's; its category code stays in `details` beside Withings' numbers. */
export const workoutOf = (workout: Workout): WorkoutRecord => {
  const data = numbersOf(workout.data);
  const known = {
    distance: data.distance,
    energy: data.calories,
    heart_rate_average: data.hr_average,
    heart_rate_max: data.hr_max,
    steps: data.steps,
  };
  return {
    activity: activityOf(workout.category),
    details: { ...data, category: workout.category },
    end: instantOf(workout.enddate),
    key: `workout/${workout.id}`,
    origin: { device: deviceOf(workout.model, workout.model_id) },
    start: instantOf(workout.startdate),
    type: "workout",
    ...Object.fromEntries(
      Object.entries(known).filter(([, value]) => value !== undefined)
    ),
    ...zoneOf(workout.timezone),
  };
};
