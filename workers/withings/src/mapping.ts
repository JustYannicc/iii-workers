// Withings' records in the health layer's shapes. Withings is metric throughout, so every value
// is already in its kind's own unit and no `unit` is given.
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

/** A measure group's readings the layer has kinds for, one sample each. */
export const samplesOf = (
  group: MeasureGroup,
  zone: string | null | undefined
): SampleRecord[] =>
  group.attrib === AMBIGUOUS
    ? []
    : group.measures.flatMap((measure) => {
        const kind = MEASURE_TYPES[measure.type]?.kind;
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

const given = (value: number | null | undefined): value is number =>
  value !== null && value !== undefined;

// Withings counts moderate and intense activity in seconds; the layer counts active minutes.
const minutesActive = (day: ActivityDay) =>
  given(day.moderate) || given(day.intense)
    ? ((day.moderate ?? 0) + (day.intense ?? 0)) / 60
    : undefined;

/** A day of activity as the layer's daily records, one per kind Withings counted. */
export const dailyOf = (day: ActivityDay): DailyRecord[] => {
  if (!isDate(day.date)) {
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

/** Sleep Get's segments as the layer's spans, in order; states it does not know are left out. */
export const stagesOf = (segments: readonly SleepSegment[]) =>
  segments
    .flatMap((segment) => {
      const stage = stageOf(segment.state);
      return stage === undefined || segment.enddate <= segment.startdate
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
  segments: readonly SleepSegment[]
): SleepRecord => {
  const details = numbersOf(summary.data);
  const counted = stageSecondsOf(details);
  const score = details.sleep_score;
  return {
    details,
    end: instantOf(summary.enddate),
    key: `sleep/${summary.id}`,
    origin: { device: deviceOf(summary.model, summary.model_id) },
    stages: stagesOf(segments),
    start: instantOf(summary.startdate),
    type: "sleep",
    ...(score === undefined ? {} : { score }),
    ...(counted.length === 0
      ? {}
      : { stage_seconds: Object.fromEntries(counted) }),
    ...zoneOf(summary.timezone),
  };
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
