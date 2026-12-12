// Sleep and exercise sessions in the health layer's shapes.
import type { Schema } from "effect";
import type {
  HealthRecord,
  SleepRecord,
  Stage,
  WorkoutRecord,
} from "health/contracts";

import {
  isInstant,
  keyOf,
  listAt,
  numberAt,
  objectAt,
  offsetOf,
  originOf,
  payloadOf,
  textAt,
} from "./points.ts";
import type { Building, Json, Point } from "./points.ts";

/**
 * Google's stages in the layer's words. RESTLESS is Fitbit's classic (pre-stages) restless
 * minute: moving, and counted outside minutesAsleep, so it is awake here. ASLEEP is a classic
 * night's asleep minute, without stages.
 */
const STAGES = new Map<string, Stage>(
  Object.entries({
    ASLEEP: "asleep",
    AWAKE: "awake",
    DEEP: "deep",
    LIGHT: "light",
    REM: "rem",
    RESTLESS: "awake",
  } as const)
);

/** A session's times, with the offset of the end it is dated by: a night's end, a workout's start. */
const timesOf = (
  payload: Json | undefined,
  datedBy: "startUtcOffset" | "endUtcOffset"
) => {
  const interval = objectAt(payload, "interval");
  const start = textAt(interval, "startTime");
  const end = textAt(interval, "endTime");
  return start === undefined ||
    end === undefined ||
    !isInstant(start) ||
    !isInstant(end)
    ? undefined
    : { end, offset: offsetOf(textAt(interval, datedBy)), start };
};

const SUMMARY = [
  "minutesInSleepPeriod",
  "minutesAsleep",
  "minutesAwake",
  "minutesToFallAsleep",
  "minutesAfterWakeUp",
] as const;

const flag = (value: Schema.Json | undefined) => (value === true ? 1 : 0);

export const sleepOf = (point: Point): HealthRecord[] => {
  const payload = payloadOf(point, "sleep");
  // The layer dates a night by its end, so a night across a time-zone change keeps the offset
  // of the day it ended on.
  const times = timesOf(payload, "endUtcOffset");
  if (times === undefined) {
    return [];
  }
  const stages = listAt(payload, "stages").flatMap((each) => {
    const stage = STAGES.get(textAt(each, "type") ?? "");
    const start = textAt(each, "startTime");
    const end = textAt(each, "endTime");
    return stage === undefined ||
      start === undefined ||
      end === undefined ||
      !isInstant(start) ||
      !isInstant(end)
      ? []
      : [{ end, stage, start }];
  });
  const summary = objectAt(payload, "summary");
  const metadata = objectAt(payload, "metadata");
  // Only the stages Google counted: RESTLESS adds to awake.
  const seconds: Partial<Record<Stage, number>> = {};
  const details: Record<string, number> = {};
  details.mainSleep = flag(metadata?.mainSleep);
  details.nap = flag(metadata?.nap);
  for (const name of SUMMARY) {
    const value = numberAt(summary, name);
    if (value !== undefined) {
      details[name] = value;
    }
  }
  const counted = listAt(summary, "stagesSummary");
  for (const each of counted) {
    const type = textAt(each, "type") ?? "";
    const stage = STAGES.get(type);
    const minutes = numberAt(each, "minutes");
    const count = numberAt(each, "count");
    if (stage !== undefined && minutes !== undefined) {
      seconds[stage] = (seconds[stage] ?? 0) + minutes * 60;
    }
    if (count !== undefined && stage !== undefined) {
      details[`stagesSummary.${type}.count`] = count;
    }
  }
  const origin = originOf(point);
  const record: Building<SleepRecord> = {
    details,
    end: times.end,
    key: keyOf(point, "sleep", times.start),
    stages,
    start: times.start,
    type: "sleep",
  };
  if (Object.keys(seconds).length > 0) {
    record.stage_seconds = seconds;
  }
  if (times.offset !== undefined) {
    record.offset = times.offset;
  }
  if (origin !== undefined) {
    record.origin = origin;
  }
  return [record];
};

// Google's exercise types in the layer's words where they differ; the rest in lowercase words.
const ACTIVITIES = new Map<string, string>(
  Object.entries({
    ACTIVITY: "other",
    BIKING: "cycling",
    EXERCISE_TYPE_UNSPECIFIED: "other",
    FUNCTIONAL_STRENGTH_TRAINING: "strength",
    STRENGTH_TRAINING: "strength",
    WEIGHTLIFTING: "strength",
  })
);

const activityOf = (type: string | undefined) =>
  type === undefined
    ? "other"
    : (ACTIVITIES.get(type) ?? type.toLowerCase().replaceAll("_", " ")).slice(
        0,
        80
      );

/** "900s" → 900. */
const secondsOf = (duration: string | undefined) => {
  const match = /^(?<seconds>\d+(?:\.\d+)?)s$/u.exec(duration ?? "");
  return match?.groups?.seconds === undefined
    ? undefined
    : Number(match.groups.seconds);
};

export const workoutOf = (point: Point): HealthRecord[] => {
  const payload = payloadOf(point, "exercise");
  const times = timesOf(payload, "startUtcOffset");
  if (times === undefined) {
    return [];
  }
  const metrics = objectAt(payload, "metricsSummary");
  const distance = numberAt(metrics, "distanceMillimeters");
  const energy = numberAt(metrics, "caloriesKcal");
  const heart = numberAt(metrics, "averageHeartRateBeatsPerMinute");
  const steps = numberAt(metrics, "steps");
  const details: Record<string, number> = {};
  const active = secondsOf(textAt(payload, "activeDuration"));
  if (active !== undefined) {
    details.activeDurationSeconds = active;
  }
  for (const name of [
    "activeZoneMinutes",
    "elevationGainMillimeters",
    "averageSpeedMillimetersPerSecond",
    "averagePaceSecondsPerMeter",
    "runVo2Max",
    "totalSwimLengths",
  ]) {
    const value = numberAt(metrics, name);
    if (value !== undefined) {
      details[name] = value;
    }
  }
  const origin = originOf(point);
  const record: Building<WorkoutRecord> = {
    activity: activityOf(textAt(payload, "exerciseType")),
    details,
    end: times.end,
    key: keyOf(point, "exercise", times.start),
    start: times.start,
    type: "workout",
  };
  if (distance !== undefined) {
    record.distance = distance / 1000;
  }
  if (energy !== undefined) {
    record.energy = energy;
  }
  if (heart !== undefined) {
    record.heart_rate_average = heart;
  }
  if (steps !== undefined) {
    record.steps = steps;
  }
  if (times.offset !== undefined) {
    record.offset = times.offset;
  }
  if (origin !== undefined) {
    record.origin = origin;
  }
  return [record];
};
