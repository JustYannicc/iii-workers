/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Withings' own reads, under its own name: what the health layer has no shape for (every measure
// type, heart rate zones, every sleep number, a night minute by minute) stays reachable here.
import { Schema } from "effect";
import { Instant, LocalDate } from "health/backend";
import { defineFunction } from "iii-effect/contract";

import {
  account,
  days,
  device,
  Failure,
  Numbers,
  optional,
  pageInput,
  Paging,
  RangeRefused,
  span,
  timeZone,
} from "./shared.ts";

export const Device = Schema.Struct({
  battery: optional(Schema.String, "low, medium or high."),
  deviceid: optional(Schema.String, "Withings' id for the device."),
  first_session: optional(Instant, "When it was first used."),
  hash_deviceid: optional(
    Schema.String,
    "The id Withings' data answers name the device by."
  ),
  last_session: optional(Instant, "When it last sent data."),
  model: optional(Schema.String, "Its name, such as Sleep Analyzer."),
  model_id: optional(Schema.Int, "Withings' number for the model."),
  time_zone: timeZone,
  type: optional(
    Schema.String,
    "Scale, Sleep Monitor, Activity Tracker, Blood Pressure Monitor and so on."
  ),
});
export type Device = typeof Device.Type;

export const listDevices = defineFunction({
  title: "List your devices",
  description:
    "The devices on the Withings account, with model, battery and when each last sent data.",
  error: Failure,
  id: "withings::devices::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({ devices: Schema.Array(Device) }),
  readOnly: true,
});

export const MeasureGroup = Schema.Struct({
  attrib: optional(
    Schema.Int,
    "How it was taken: 0 by a device and this person's, 1 by a device but possibly someone else's, 2 by hand."
  ),
  category: optional(Schema.Int, "1 a real measurement, 2 a goal."),
  date: Instant,
  device: optional(device, "The device, when Withings names it."),
  id: Schema.Int.annotate({ description: "Withings' grpid." }),
  measures: Schema.Array(
    Schema.Struct({
      name: optional(
        Schema.String,
        "The type in words with its unit, such as weight_kg."
      ),
      type: Schema.Int.annotate({ description: "Withings' meastype." }),
      value: Schema.Finite.annotate({
        description: "The value, decoded (value × 10^unit).",
      }),
    })
  ),
  modified: optional(Instant, "When it last changed."),
});
export type MeasureGroup = typeof MeasureGroup.Type;

export const listMeasures = defineFunction({
  title: "List weight and other measurements",
  description:
    "Measure groups (one weigh-in, one blood pressure reading) between two moments, every type Withings has: weight and body composition, blood pressure, temperature, SpO2, pulse wave velocity, vascular age, ECG intervals, AFib.",
  error: Failure,
  id: "withings::measures::list",
  input: Schema.Struct({
    account,
    category: optional(
      Schema.Literals([1, 2]),
      "1 for measurements (the default), 2 for goals."
    ),
    end: optional(Instant, "The last moment; now unless given."),
    start: optional(Instant, "The first moment; the beginning unless given."),
    types: optional(
      Schema.Array(Schema.Int).check(Schema.isMaxLength(50)),
      "Only these meastypes, such as [1, 6] for weight and fat ratio; every type unless given."
    ),
    ...pageInput,
  }),
  output: Schema.Struct({
    groups: Schema.Array(MeasureGroup),
    time_zone: timeZone,
    ...Paging,
  }),
  readOnly: true,
});

export const ActivityDay = Schema.Struct({
  brand: optional(
    Schema.Int,
    "1 for Withings' own devices, 18 for data imported from another app."
  ),
  date: LocalDate,
  device,
  time_zone: timeZone,
  values: Numbers.annotate({
    description:
      "steps, distance (m), elevation (floors), soft, moderate, intense and active (seconds), calories (active kcal), totalcalories, hr_average, hr_min, hr_max, hr_zone_0 to hr_zone_3 (seconds).",
  }),
});

export const listActivity = defineFunction({
  title: "Show daily activity",
  description:
    "Days of activity between two days: steps, distance, floors, active time and calories, heart rate zones, per device.",
  error: Failure,
  id: "withings::activity::list",
  input: Schema.Struct({ account, ...days, ...pageInput }),
  output: Schema.Struct({ days: Schema.Array(ActivityDay), ...Paging }),
  readOnly: true,
});

export const Night = Schema.Struct({
  data: Numbers.annotate({
    description:
      "Every field Withings gave: durations in seconds (total_timeinbed, total_sleep_time, lightsleepduration, deepsleepduration, remsleepduration, wakeupduration, sleep_latency, waso), wakeupcount, sleep_efficiency, sleep_score, hr_*, rr_*, breathing_disturbances_intensity, snoring, apnea_hypopnea_index, rmssd_*; many need a paid plan.",
  }),
  date: LocalDate.annotate({ description: "The day the night ended." }),
  device,
  end: Instant,
  id: Schema.Int,
  start: Instant,
  time_zone: timeZone,
});

export const listSleep = defineFunction({
  title: "List nights of sleep",
  description:
    "Nights between two days, each with every number Withings gives: durations per stage, score, heart and breathing rate, snoring, breathing disturbances.",
  error: Failure,
  id: "withings::sleep::list",
  input: Schema.Struct({ account, ...days, ...pageInput }),
  output: Schema.Struct({ nights: Schema.Array(Night), ...Paging }),
  readOnly: true,
});

const Point = Schema.Struct({ at: Instant, value: Schema.Finite });

export const sleepSeries = defineFunction({
  title: "Show one night in detail",
  description:
    "One night at full resolution, at most 24 hours: its sleep states in order, and the minute-by-minute heart rate, breathing rate, snoring, RMSSD, SDNN and movement Withings recorded.",
  error: Schema.Union([...Failure.members, RangeRefused]),
  id: "withings::sleep::series",
  input: Schema.Struct({ account, ...span }),
  output: Schema.Struct({
    segments: Schema.Array(
      Schema.Struct({
        end: Instant,
        stage: optional(
          Schema.String,
          "awake, light, deep, rem, asleep or out_of_bed."
        ),
        start: Instant,
        state: Schema.Int.annotate({
          description:
            "Withings' state: 0 awake, 1 light, 2 deep, 3 REM, 4 manual, 5 unspecified, 15 out of bed.",
        }),
      })
    ),
    series: Schema.Record(Schema.String, Schema.Array(Point)).annotate({
      description:
        "hr, rr, snoring, rmssd, sdnn_1 and mvt_score, each a list of moments and values.",
    }),
  }),
  readOnly: true,
});

export const WorkoutOut = Schema.Struct({
  activity: Schema.String.annotate({
    description: "The category in words, such as running.",
  }),
  category: Schema.Int.annotate({ description: "Withings' category code." }),
  data: Numbers.annotate({
    description:
      "calories, distance (m), steps, elevation, hr_average, hr_min, hr_max, hr_zone_*, intensity, pause_duration, spo2_average, pool_laps, strokes.",
  }),
  device,
  end: Instant,
  id: Schema.Int,
  start: Instant,
  time_zone: timeZone,
});

export const listWorkouts = defineFunction({
  title: "List workouts",
  description:
    "Workouts between two days, with their category and every number Withings recorded.",
  error: Failure,
  id: "withings::workouts::list",
  input: Schema.Struct({ account, ...days, ...pageInput }),
  output: Schema.Struct({ workouts: Schema.Array(WorkoutOut), ...Paging }),
  readOnly: true,
});

const Moment = Schema.Struct({
  at: Instant,
  device: optional(device, "The device, when Withings names it."),
  values: Numbers,
});
export type Moment = typeof Moment.Type;

export const intraday = defineFunction({
  title: "Show a day's activity in detail",
  description:
    "Activity at full resolution over at most 24 hours: per moment steps, elevation, calories, distance, duration, heart rate, SpO2 and HRV where the device records them.",
  error: Schema.Union([...Failure.members, RangeRefused]),
  id: "withings::intraday::get",
  input: Schema.Struct({ account, ...span }),
  output: Schema.Struct({
    points: Schema.Array(Moment),
  }),
  readOnly: true,
});
