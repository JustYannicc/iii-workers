// Apple Health's words and formats, and how each becomes the health layer's. Pure functions: the
// streaming reader (reader.ts) calls them per element.
import { hash } from "node:crypto";

import { toCanonical } from "health/contracts";
import type { Kind, Origin, Stage } from "health/contracts";

/** Quantity and category types that map onto one kind of sample. */
const KIND_OF: Readonly<Record<string, Kind>> = {
  HKCategoryTypeIdentifierMindfulSession: "mindful_minutes",
  HKQuantityTypeIdentifierActiveEnergyBurned: "active_energy",
  HKQuantityTypeIdentifierAppleExerciseTime: "active_minutes",
  HKQuantityTypeIdentifierAppleSleepingWristTemperature: "skin_temperature",
  HKQuantityTypeIdentifierBasalEnergyBurned: "basal_energy",
  HKQuantityTypeIdentifierBloodGlucose: "blood_glucose",
  HKQuantityTypeIdentifierBloodPressureDiastolic: "blood_pressure_diastolic",
  HKQuantityTypeIdentifierBloodPressureSystolic: "blood_pressure_systolic",
  HKQuantityTypeIdentifierBodyFatPercentage: "body_fat",
  HKQuantityTypeIdentifierBodyMass: "weight",
  HKQuantityTypeIdentifierBodyTemperature: "body_temperature",
  HKQuantityTypeIdentifierDistanceWalkingRunning: "distance",
  HKQuantityTypeIdentifierFlightsClimbed: "floors",
  HKQuantityTypeIdentifierHeartRate: "heart_rate",
  HKQuantityTypeIdentifierHeartRateVariabilitySDNN: "hrv_sdnn",
  HKQuantityTypeIdentifierHeight: "height",
  HKQuantityTypeIdentifierLeanBodyMass: "lean_mass",
  HKQuantityTypeIdentifierOxygenSaturation: "spo2",
  HKQuantityTypeIdentifierRespiratoryRate: "respiratory_rate",
  HKQuantityTypeIdentifierRestingHeartRate: "resting_heart_rate",
  HKQuantityTypeIdentifierStepCount: "steps",
  HKQuantityTypeIdentifierVO2Max: "vo2_max",
  HKQuantityTypeIdentifierWalkingHeartRateAverage: "walking_heart_rate",
};

export const SLEEP_TYPE = "HKCategoryTypeIdentifierSleepAnalysis";
const MINDFUL_TYPE = "HKCategoryTypeIdentifierMindfulSession";

export const kindOf = (type: string): Kind | undefined => KIND_OF[type];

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
  return typeof toCanonical(kind, value, unit) === "number"
    ? { unit, value }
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

const STAGES: Readonly<Record<string, Stage>> = {
  HKCategoryValueSleepAnalysisAsleep: "asleep",
  HKCategoryValueSleepAnalysisAsleepCore: "light",
  HKCategoryValueSleepAnalysisAsleepDeep: "deep",
  HKCategoryValueSleepAnalysisAsleepREM: "rem",
  HKCategoryValueSleepAnalysisAsleepUnspecified: "asleep",
  HKCategoryValueSleepAnalysisAwake: "awake",
  HKCategoryValueSleepAnalysisInBed: "in_bed",
};

export const stageOf = (value: string | undefined): Stage | undefined =>
  value === undefined ? undefined : STAGES[value];

const ACTIVITIES: Readonly<Record<string, string>> = {
  CoreTraining: "core training",
  FunctionalStrengthTraining: "strength",
  HighIntensityIntervalTraining: "hiit",
  MixedCardio: "mixed cardio",
  TraditionalStrengthTraining: "strength",
};

/** HKWorkoutActivityTypeTraditionalStrengthTraining → strength; unknown ones in words. */
export const activityOf = (type: string | undefined): string => {
  const name = (type ?? "").replace(/^HKWorkoutActivityType/u, "");
  if (name === "") {
    return "other";
  }
  return (
    ACTIVITIES[name] ??
    name
      .replaceAll(/(?<=[a-z])(?=[A-Z])/gu, " ")
      .toLowerCase()
      .slice(0, 80)
  );
};

const METRES: Readonly<Record<string, number>> = {
  cm: 0.01,
  ft: 0.3048,
  km: 1000,
  m: 1,
  mi: 1609.344,
  yd: 0.9144,
};
const KCAL: Readonly<Record<string, number>> = {
  Cal: 1,
  cal: 0.001,
  kJ: 1 / 4.184,
  kcal: 1,
};

const scaled = (
  table: Readonly<Record<string, number>>,
  raw: string | undefined,
  unit: string | undefined
): number | undefined => {
  const factor = unit === undefined ? undefined : table[unit];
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

const offsetFormats = new Map<string, Intl.DateTimeFormat | null>();

const DAY_MS = 86_400_000;
/** Offsets by zone and day, for days without a change of offset in them. */
const dayOffsets = new Map<string, Map<number, number>>();

/** Minutes east of UTC in an IANA zone at an instant; undefined for a zone Intl does not know. */
export const offsetIn = (zone: string, ms: number): number | undefined => {
  // Intl is slow, and an export asks millions of times: ask once a day, and exactly on the
  // days the offset changes.
  const day = Math.floor(ms / DAY_MS);
  let days = dayOffsets.get(zone);
  const known = days?.get(day);
  if (known !== undefined) {
    return known;
  }
  const atStart = exactOffset(zone, day * DAY_MS);
  if (
    atStart === undefined ||
    atStart !== exactOffset(zone, (day + 1) * DAY_MS - 1)
  ) {
    return atStart === undefined ? undefined : exactOffset(zone, ms);
  }
  if (days === undefined) {
    days = new Map();
    dayOffsets.set(zone, days);
  }
  days.set(day, atStart);
  return atStart;
};

const exactOffset = (zone: string, ms: number): number | undefined => {
  let format = offsetFormats.get(zone);
  if (format === undefined) {
    try {
      format = new Intl.DateTimeFormat("en-US", {
        timeZone: zone,
        timeZoneName: "longOffset",
      });
    } catch {
      format = null;
    }
    offsetFormats.set(zone, format);
  }
  if (format === null) {
    return undefined;
  }
  const name =
    format.formatToParts(ms).find((part) => part.type === "timeZoneName")
      ?.value ?? "";
  const match = /GMT(?<sign>[+-])(?<h>\d{2}):(?<m>\d{2})/u.exec(name)?.groups;
  if (match === undefined) {
    return 0;
  }
  const total = Number(match.h) * 60 + Number(match.m);
  return match.sign === "-" ? -total : total;
};

const ZONE = /^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)*$/u;

/** Whether a zone is one the health layer and Intl both take. */
export const isZone = (zone: string): boolean =>
  ZONE.test(zone) && offsetIn(zone, 0) !== undefined;

const dates = new Map<number, string>();

/** The day an instant falls on at an offset. */
export const localDate = (ms: number, offset: number): string => {
  const day = Math.floor((ms + offset * 60_000) / DAY_MS);
  let date = dates.get(day);
  if (date === undefined) {
    date = new Date(day * DAY_MS).toISOString().slice(0, 10);
    dates.set(day, date);
  }
  return date;
};

/** A short stable id: the first 22 characters of the SHA-256 of the text, base64url. */
export const shortHash = (text: string): string =>
  hash("sha256", text, "base64url").slice(0, 22);

const label = (text: string | undefined): string | undefined => {
  const trimmed = text?.trim();
  return trimmed === undefined || trimmed === ""
    ? undefined
    : trimmed.slice(0, 200);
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
  const id = `${sourceName ?? ""}\u0000${device ?? ""}`;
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
  const origin = {
    ...(app === undefined ? {} : { app }),
    ...(deviceName === undefined ? {} : { device: deviceName }),
  };
  if (origins.size >= MAX_ORIGINS) {
    origins.clear();
  }
  origins.set(id, origin);
  return origin;
};
