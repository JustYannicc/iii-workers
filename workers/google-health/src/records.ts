// Google Health's data points in the health layer's shapes: which types are pulled, the record
// each point becomes, in the kind's own unit, and the day it belongs to. A point whose value or
// time cannot be read is left out and counted, never guessed.
import type {
  DailyRecord,
  HealthRecord,
  Kind,
  SampleRecord,
  Window,
} from "health/contracts";

import {
  dateOf,
  isInstant,
  keyOf,
  listAt,
  localDay,
  numberAt,
  objectAt,
  offsetOf,
  originOf,
  payloadOf,
  textAt,
} from "./points.ts";
import type { Building, Json, Point } from "./points.ts";
import { sleepOf, workoutOf } from "./sessions.ts";
import { layoutOf } from "./types.ts";

/** One value a point gives: the kind, the payload field, and how to reach the kind's unit. */
interface Measure {
  readonly kind: Kind;
  readonly read: (payload: Json) => number | undefined;
}

const plain =
  (key: string, scale = 1) =>
  (payload: Json) => {
    const value = numberAt(payload, key);
    return value === undefined ? undefined : value * scale;
  };

/** Blood glucose in mmol/L, the layer's unit, from Google's mg/dL (1 mmol/L = 18.0156 mg/dL). */
const MG_PER_DL_PER_MMOL_PER_L = 18.0156;

/** A point's skin temperature: its sensors' readings, averaged, since the layer keeps one. */
const sensorsAverage = (payload: Json) => {
  const readings = listAt(payload, "sensorData").flatMap((each) => {
    const celsius = numberAt(each, "temperatureCelsius");
    return celsius === undefined ? [] : [celsius];
  });
  return readings.length === 0
    ? undefined
    : readings.reduce((sum, each) => sum + each, 0) / readings.length;
};

/** A data type the pull reads, and what each of its points becomes. */
export interface Pulled {
  readonly type: string;
  /** The windows a full read of some days of this type declares. */
  readonly windows: readonly Omit<Window, "from" | "to">[];
  readonly records: (point: Point) => HealthRecord[];
}

/** When a point happened: its start, end and offset, from an interval or a sample time. */
const timesOf = (payload: Json) => {
  const interval = objectAt(payload, "interval");
  if (interval !== undefined) {
    const start = textAt(interval, "startTime");
    const end = textAt(interval, "endTime");
    return {
      end,
      offset: offsetOf(textAt(interval, "startUtcOffset")),
      start,
    };
  }
  const sample = objectAt(payload, "sampleTime");
  return {
    end: undefined,
    offset: offsetOf(textAt(sample, "utcOffset")),
    start: textAt(sample, "physicalTime"),
  };
};

const samples =
  (type: string, measures: readonly Measure[]) =>
  (point: Point): HealthRecord[] => {
    const payload = payloadOf(point, type);
    if (payload === undefined) {
      return [];
    }
    const { end, offset, start } = timesOf(payload);
    if (start === undefined || !isInstant(start)) {
      return [];
    }
    const origin = originOf(point);
    const key = keyOf(point, type, start);
    return measures.flatMap(({ kind, read }) => {
      const value = read(payload);
      if (value === undefined || !Number.isFinite(value)) {
        return [];
      }
      const record: Building<SampleRecord> = {
        key: measures.length === 1 ? key : `${key}/${kind}`,
        kind,
        start,
        type: "sample",
        value,
      };
      if (end !== undefined && isInstant(end)) {
        record.end = end;
      }
      if (offset !== undefined) {
        record.offset = offset;
      }
      if (origin !== undefined) {
        record.origin = origin;
      }
      return [record];
    });
  };

const daily =
  (type: string, kind: Kind, read: (payload: Json) => number | undefined) =>
  (point: Point): HealthRecord[] => {
    const payload = payloadOf(point, type);
    const date = dateOf(objectAt(payload, "date"));
    const value = payload === undefined ? undefined : read(payload);
    if (date === undefined || value === undefined || !Number.isFinite(value)) {
      return [];
    }
    const origin = originOf(point);
    const record: Building<DailyRecord> = {
      date,
      kind,
      type: "daily",
      value,
    };
    if (origin !== undefined) {
      record.origin = origin;
    }
    return [record];
  };

const sample = (type: string, kind: Kind, read: Measure["read"]): Pulled => ({
  records: samples(type, [{ kind, read }]),
  type,
  windows: [{ kind, of: "sample" }],
});

const day = (type: string, kind: Kind, read: Measure["read"]): Pulled => ({
  records: daily(type, kind, read),
  type,
  windows: [{ kind, of: "daily" }],
});

/**
 * Everything the pull reads, in the order a pass reads it. Total calories come by roll-up. Every
 * type here goes through the everyday service; the types behind an opt-in service (cycle, moods,
 * symptoms, mindfulness sessions, food and water) are not pulled, since a pull would fail for every
 * account that has not turned that service on.
 */
export const PULLED: readonly Pulled[] = [
  // A worn minute without a step has no count field at all: it is 0 steps. A pass that reads the
  // steps of its days whole also hands in each day's wear time from them (wear.ts).
  {
    ...sample("steps", "steps", (payload) => numberAt(payload, "count") ?? 0),
    windows: [
      { kind: "steps", of: "sample" },
      { kind: "wear_time", of: "daily" },
    ],
  },
  sample("distance", "distance", plain("millimeters", 0.001)),
  sample("floors", "floors", plain("count")),
  sample("active-energy-burned", "active_energy", plain("kcal")),
  sample("basal-energy-burned", "basal_energy", plain("kcal")),
  // Fitbit's active zone minutes as they are counted: a cardio or peak minute counts two.
  sample("active-zone-minutes", "active_minutes", plain("activeZoneMinutes")),
  sample("heart-rate", "heart_rate", plain("beatsPerMinute")),
  {
    records: samples("heart-rate-variability", [
      {
        kind: "hrv_rmssd",
        read: plain("rootMeanSquareOfSuccessiveDifferencesMilliseconds"),
      },
      { kind: "hrv_sdnn", read: plain("standardDeviationMilliseconds") },
    ]),
    type: "heart-rate-variability",
    windows: [
      { kind: "hrv_rmssd", of: "sample" },
      { kind: "hrv_sdnn", of: "sample" },
    ],
  },
  sample("oxygen-saturation", "spo2", plain("percentage")),
  sample("vo2-max", "vo2_max", plain("vo2Max")),
  sample("weight", "weight", plain("weightGrams", 0.001)),
  sample("body-fat", "body_fat", plain("percentage")),
  sample("height", "height", plain("heightMillimeters", 0.001)),
  sample(
    "blood-glucose",
    "blood_glucose",
    plain("bloodGlucoseMilligramsPerDeciliter", 1 / MG_PER_DL_PER_MMOL_PER_L)
  ),
  sample(
    "core-body-temperature",
    "body_temperature",
    plain("temperatureCelsius")
  ),
  // v4beta.
  sample("skin-temperature-sensors", "skin_temperature", sensorsAverage),
  day(
    "daily-resting-heart-rate",
    "resting_heart_rate",
    plain("beatsPerMinute")
  ),
  day(
    "daily-heart-rate-variability",
    "hrv_rmssd",
    plain("averageHeartRateVariabilityMilliseconds")
  ),
  day("daily-oxygen-saturation", "spo2", plain("averagePercentage")),
  day("daily-respiratory-rate", "respiratory_rate", plain("breathsPerMinute")),
  // The night's wrist temperature against the person's own baseline.
  day(
    "daily-sleep-temperature-derivations",
    "skin_temperature_deviation",
    (payload) => {
      const nightly = numberAt(payload, "nightlyTemperatureCelsius");
      const baseline = numberAt(payload, "baselineTemperatureCelsius");
      return nightly === undefined || baseline === undefined
        ? undefined
        : nightly - baseline;
    }
  ),
  day("daily-vo2-max", "vo2_max", plain("vo2Max")),
  { records: sleepOf, type: "sleep", windows: [{ of: "sleep" }] },
  { records: workoutOf, type: "exercise", windows: [{ of: "workout" }] },
];

/** The data type whose daily roll-up gives total energy, and its window. */
export const TOTAL = {
  type: "total-calories",
  windows: [{ kind: "total_energy", of: "daily" }],
} as const satisfies Omit<Pulled, "records">;

/** A roll-up day's total calories as a daily record. */
export const totalOf = (rollup: Json): DailyRecord[] => {
  const date = dateOf(objectAt(rollup, "civilStartTime", "date"));
  const value = numberAt(objectAt(rollup, "totalCalories"), "kcalSum");
  return date === undefined || value === undefined
    ? []
    : [{ date, kind: "total_energy", type: "daily", value }];
};

/** The person's own day a point belongs to, as the day filters count it. */
export const dayOfPoint = (point: Point, type: string): string | undefined => {
  const payload = payloadOf(point, type);
  const layout = layoutOf(type);
  if (payload === undefined || layout === undefined) {
    return undefined;
  }
  if (layout === "daily") {
    return dateOf(objectAt(payload, "date"));
  }
  if (layout === "sample") {
    const at = objectAt(payload, "sampleTime");
    const instant = textAt(at, "physicalTime");
    return (
      dateOf(objectAt(at, "civilTime", "date")) ??
      (instant !== undefined && isInstant(instant)
        ? localDay(instant, offsetOf(textAt(at, "utcOffset")))
        : undefined)
    );
  }
  const interval = objectAt(payload, "interval");
  const end = type === "sleep";
  const instant = textAt(interval, end ? "endTime" : "startTime");
  return (
    dateOf(
      objectAt(interval, end ? "civilEndTime" : "civilStartTime", "date")
    ) ??
    (instant !== undefined && isInstant(instant)
      ? localDay(
          instant,
          offsetOf(textAt(interval, end ? "endUtcOffset" : "startUtcOffset"))
        )
      : undefined)
  );
};
