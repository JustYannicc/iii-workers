// Apple Health's words and formats, and how each becomes the health layer's. Pure functions: the
// streaming reader (reader.ts) calls them per element. What they keep or return past the element
// (a unit, an activity, a zone, a source's name) is detached from the XML it came from.
import { hash } from "node:crypto";

import { Result } from "effect";
import type { Types } from "effect";
import { toCanonical } from "health/contracts";
import type { Kind, Origin, Stage } from "health/contracts";

import { detached } from "./detached.ts";

/** Quantity and category types that map onto one kind of sample. */
const KIND_OF: ReadonlyMap<string, Kind> = new Map<string, Kind>([
  ["HKCategoryTypeIdentifierMindfulSession", "mindful_minutes"],
  ["HKQuantityTypeIdentifierActiveEnergyBurned", "active_energy"],
  ["HKQuantityTypeIdentifierAppleExerciseTime", "active_minutes"],
  ["HKQuantityTypeIdentifierAppleSleepingWristTemperature", "skin_temperature"],
  ["HKQuantityTypeIdentifierBasalEnergyBurned", "basal_energy"],
  ["HKQuantityTypeIdentifierBloodGlucose", "blood_glucose"],
  [
    "HKQuantityTypeIdentifierBloodPressureDiastolic",
    "blood_pressure_diastolic",
  ],
  ["HKQuantityTypeIdentifierBloodPressureSystolic", "blood_pressure_systolic"],
  ["HKQuantityTypeIdentifierBodyFatPercentage", "body_fat"],
  ["HKQuantityTypeIdentifierBodyMass", "weight"],
  ["HKQuantityTypeIdentifierBodyTemperature", "body_temperature"],
  ["HKQuantityTypeIdentifierDistanceWalkingRunning", "distance"],
  ["HKQuantityTypeIdentifierFlightsClimbed", "floors"],
  ["HKQuantityTypeIdentifierHeartRate", "heart_rate"],
  ["HKQuantityTypeIdentifierHeartRateVariabilitySDNN", "hrv_sdnn"],
  ["HKQuantityTypeIdentifierHeight", "height"],
  ["HKQuantityTypeIdentifierLeanBodyMass", "lean_mass"],
  ["HKQuantityTypeIdentifierOxygenSaturation", "spo2"],
  ["HKQuantityTypeIdentifierRespiratoryRate", "respiratory_rate"],
  ["HKQuantityTypeIdentifierRestingHeartRate", "resting_heart_rate"],
  ["HKQuantityTypeIdentifierStepCount", "steps"],
  ["HKQuantityTypeIdentifierVO2Max", "vo2_max"],
  ["HKQuantityTypeIdentifierWalkingHeartRateAverage", "walking_heart_rate"],
]);

export const SLEEP_TYPE = "HKCategoryTypeIdentifierSleepAnalysis";
const MINDFUL_TYPE = "HKCategoryTypeIdentifierMindfulSession";

export const kindOf = (type: string): Kind | undefined => KIND_OF.get(type);

/** A sample's value in a unit its kind takes, or undefined when it takes none of them. */
export const sampleValue = (
  type: string,
  kind: Kind,
  raw: string | undefined,
  rawUnit: string | undefined,
  startMs: number,
  endMs: number
): { readonly unit: string; readonly value: number } | undefined => {
  if (type === MINDFUL_TYPE) {
    return { unit: "min", value: (endMs - startMs) / 60_000 };
  }
  const value = Number(raw);
  if (raw === undefined || raw === "" || !Number.isFinite(value)) {
    return undefined;
  }
  const unit = unitFor(kind, rawUnit ?? "", value);
  return Result.isSuccess(toCanonical(kind, value, unit))
    ? { unit: detached(unit), value }
    : undefined;
};

/** Apple's unit as the kind writes it: a percentage Apple stores as a fraction becomes `ratio`. */
const unitFor = (kind: Kind, unit: string, value: number): string => {
  if ((kind === "spo2" || kind === "body_fat") && unit === "%" && value <= 1) {
    return "ratio";
  }
  if (kind === "vo2_max" && /^ml\/(?:min·kg|kg·min|kg\/min)$/iu.test(unit)) {
    return "ml/kg/min";
  }
  // Apple writes glucose in millimoles with its molar mass: mmol<180.1558800000541>/L.
  if (kind === "blood_glucose" && /^mmol<[\d.]+>\/L$/u.test(unit)) {
    return "mmol/L";
  }
  return unit;
};

const STAGES: ReadonlyMap<string, Stage> = new Map<string, Stage>([
  ["HKCategoryValueSleepAnalysisAsleep", "asleep"],
  ["HKCategoryValueSleepAnalysisAsleepCore", "light"],
  ["HKCategoryValueSleepAnalysisAsleepDeep", "deep"],
  ["HKCategoryValueSleepAnalysisAsleepREM", "rem"],
  ["HKCategoryValueSleepAnalysisAsleepUnspecified", "asleep"],
  ["HKCategoryValueSleepAnalysisAwake", "awake"],
  ["HKCategoryValueSleepAnalysisInBed", "in_bed"],
]);

export const stageOf = (value: string | undefined): Stage | undefined =>
  value === undefined ? undefined : STAGES.get(value);

const ACTIVITIES: ReadonlyMap<string, string> = new Map([
  ["CoreTraining", "core training"],
  ["FunctionalStrengthTraining", "strength"],
  ["HighIntensityIntervalTraining", "hiit"],
  ["MixedCardio", "mixed cardio"],
  ["TraditionalStrengthTraining", "strength"],
]);

/** HKWorkoutActivityTypeTraditionalStrengthTraining → strength; unknown ones in words. */
export const activityOf = (type: string | undefined): string => {
  const name = (type ?? "").replace(/^HKWorkoutActivityType/u, "");
  if (name === "") {
    return "other";
  }
  return (
    ACTIVITIES.get(name) ??
    detached(
      name
        .slice(0, 80)
        .replaceAll(/(?<=[a-z])(?=[A-Z])/gu, " ")
        .toLowerCase()
        .slice(0, 80)
    )
  );
};

const METRES: ReadonlyMap<string, number> = new Map([
  ["cm", 0.01],
  ["ft", 0.3048],
  ["km", 1000],
  ["m", 1],
  ["mi", 1609.344],
  ["yd", 0.9144],
]);
const KCAL: ReadonlyMap<string, number> = new Map([
  ["Cal", 1],
  ["cal", 0.001],
  ["kJ", 1 / 4.184],
  ["kcal", 1],
]);

const scaled = (
  table: ReadonlyMap<string, number>,
  raw: string | undefined,
  unit: string | undefined
): number | undefined => {
  const factor = unit === undefined ? undefined : table.get(unit);
  const value = Number(raw);
  return raw === undefined || factor === undefined || !Number.isFinite(value)
    ? undefined
    : value * factor;
};

export const metres = (raw: string | undefined, unit: string | undefined) =>
  scaled(METRES, raw, unit);
export const kilocalories = (
  raw: string | undefined,
  unit: string | undefined
) => scaled(KCAL, raw, unit);

export interface Moment {
  readonly ms: number;
  /** The offset written beside it: the phone's at export time, not when it was recorded. */
  readonly written: number;
}

const ZERO = 48;
/** The number of `length` digits at `at`, or NaN. */
const digits = (text: string, at: number, length: number): number => {
  let value = 0;
  for (let index = at; index < at + length; index += 1) {
    const digit = (text.codePointAt(index) ?? 0) - ZERO;
    if (digit < 0 || digit > 9) {
      return Number.NaN;
    }
    value = value * 10 + digit;
  }
  return value;
};

/**
 * `2019-07-19 10:36:11 -0700` as an instant and the offset written with it. Read by position:
 * a large export has millions of them.
 */
export const parseDate = (text: string | undefined): Moment | undefined => {
  if (text?.length !== 25 || text[10] !== " " || text[19] !== " ") {
    return undefined;
  }
  const sign = text[20] === "-" ? -1 : 1;
  const written = sign * (digits(text, 21, 2) * 60 + digits(text, 23, 2));
  const local = Date.UTC(
    digits(text, 0, 4),
    digits(text, 5, 2) - 1,
    digits(text, 8, 2),
    digits(text, 11, 2),
    digits(text, 14, 2),
    digits(text, 17, 2)
  );
  const ms = local - written * 60_000;
  return Number.isFinite(ms) ? { ms, written } : undefined;
};

export const instant = (ms: number): string => new Date(ms).toISOString();

/** A short stable id: the first 22 characters of the SHA-256 of the text, base64url. */
export const shortHash = (text: string): string =>
  hash("sha256", text, "base64url").slice(0, 22);

/** A name as an origin keeps it: trimmed, at most 200 characters, detached from the XML. */
const label = (text: string | undefined): string | undefined => {
  const trimmed = text?.trim();
  return trimmed === undefined || trimmed === ""
    ? undefined
    : detached(trimmed.slice(0, 200));
};

/** The value of `key:` in Apple's device string, such as `name:Apple Watch`. */
const deviceField = (device: string, key: string): string | undefined => {
  const marker = `, ${key}:`;
  const at = device.indexOf(marker);
  if (at === -1) {
    return undefined;
  }
  const from = at + marker.length;
  const ends = [device.indexOf(",", from), device.indexOf(">", from)].filter(
    (index) => index !== -1
  );
  return device.slice(from, ends.length === 0 ? undefined : Math.min(...ends));
};

/**
 * The device as a record's key holds it: Apple's device string without the object's address it
 * starts with (`<<HKDevice: 0x282a45810>, `), which differs between exports of the same record.
 */
export const deviceKey = (device: string | undefined): string =>
  (device ?? "").replace(/^<<HKDevice: 0x[\da-f]+>, /iu, "");

/** Origins by a hash of the source's name and device string, never by the strings themselves. */
const origins = new Map<string, Origin>();
const MAX_ORIGINS = 10_000;

/**
 * Which device and app wrote a record: the `name:` of the device string (`model:` without one),
 * and the source's name. Both stay in the person's own store and are never logged.
 */
export const originOf = (
  sourceName: string | undefined,
  device: string | undefined
): Origin => {
  const id = shortHash(`${sourceName ?? ""}\u0000${device ?? ""}`);
  const known = origins.get(id);
  if (known !== undefined) {
    return known;
  }
  const deviceName =
    device === undefined
      ? undefined
      : (label(deviceField(device, "name")) ??
        label(deviceField(device, "model")));
  const app = label(sourceName);
  const origin: Types.Mutable<Origin> = {};
  if (app !== undefined) {
    origin.app = app;
  }
  if (deviceName !== undefined) {
    origin.device = deviceName;
  }
  if (origins.size >= MAX_ORIGINS) {
    origins.clear();
  }
  origins.set(id, origin);
  return origin;
};
