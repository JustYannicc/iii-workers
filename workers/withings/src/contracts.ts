/* oxlint-disable max-classes-per-file, no-redeclare -- the failures are one-line tagged classes; a schema and its type share a name. */
// What the worker offers, for callers to import as `withings/contracts`: the health layer's pull,
// and Withings' own reads. Every function takes `account`, the name of a connected Withings
// account; without it the default account is used. Nothing here writes to Withings.
import { Schema } from "effect";
import { Instant, LocalDate, pullContract } from "health/contracts";
import { defineFunction } from "iii-effect/contract";

import { service } from "./service.ts";

export { ServiceRefused, UnexpectedAnswer } from "connect/service";

/** Withings answered, and its `status` said no: a bad parameter, a rate limit, a timeout. */
export class WithingsRefused extends Schema.TaggedError<WithingsRefused>()(
  "WithingsRefused",
  { reason: Schema.String, status: Schema.Int }
) {
  override get message() {
    return `Withings refused the request (status ${this.status}): ${this.reason}`;
  }
}

/** A span the function cannot ask Withings for: Withings answers at most 24 hours at once. */
export class RangeRefused extends Schema.TaggedError<RangeRefused>()(
  "RangeRefused",
  { reason: Schema.String }
) {
  override get message() {
    return this.reason;
  }
}

/** Withings' status for too many requests: 120 a minute for the whole app. */
export const RATE_LIMITED = 601;

/** What any Withings function can fail with. The first two say what a person has to do. */
export const Failure = Schema.Union([
  ...service.Failure.members,
  WithingsRefused,
]);
const { account } = service;

const optional = <S extends Schema.Top>(schema: S, description: string) =>
  Schema.optionalKey(schema.annotate({ description }));

const Numbers = Schema.Record(Schema.String, Schema.Finite).annotate({
  description:
    "Withings' own numbers by its own names; a field the account's plan does not include is absent.",
});

const Paging = {
  more: Schema.Boolean.annotate({
    description: "Whether another page follows.",
  }),
  offset: optional(Schema.Int, "Pass as offset for the next page."),
};

const pageInput = {
  offset: optional(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    "The offset of the previous page, to read on."
  ),
};

const days = {
  from: LocalDate.annotate({
    description: "The first day, in the account's own time zone.",
  }),
  to: LocalDate.annotate({ description: "The last day, included." }),
};

const span = {
  end: Instant.annotate({
    description: "The end, at most 24 hours after start.",
  }),
  start: Instant,
};

const timeZone = optional(Schema.String, "The record's IANA time zone.");
const device = Schema.String.annotate({
  description:
    "The device that made it, by name, such as Sleep Analyzer; data Withings imported from another app is named for that app's tracker, such as GoogleFit tracker.",
});

/** The health layer's pull: records changed since a cursor, in the layer's shapes. */
export const pull = pullContract("withings");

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
  description:
    "Workouts between two days, with their category and every number Withings recorded.",
  error: Failure,
  id: "withings::workouts::list",
  input: Schema.Struct({ account, ...days, ...pageInput }),
  output: Schema.Struct({ workouts: Schema.Array(WorkoutOut), ...Paging }),
  readOnly: true,
});

export const intraday = defineFunction({
  description:
    "Activity at full resolution over at most 24 hours: per moment steps, elevation, calories, distance, duration, heart rate, SpO2 and HRV where the device records them.",
  error: Schema.Union([...Failure.members, RangeRefused]),
  id: "withings::intraday::get",
  input: Schema.Struct({ account, ...span }),
  output: Schema.Struct({
    points: Schema.Array(
      Schema.Struct({
        at: Instant,
        device: optional(device, "The device, when Withings names it."),
        values: Numbers,
      })
    ),
  }),
  readOnly: true,
});
