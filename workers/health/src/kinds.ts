// The kinds of measurement every source is translated into: one id, one canonical unit, and how
// a day of it adds up. A source hands a value in any unit listed for its kind; the layer converts
// it once, here, so every consumer reads the same unit whatever recorded it.

import { Result } from "effect";

/** How a day of a kind adds up from its samples. */
export type Aggregate = "sum" | "average" | "latest";

export interface KindInfo {
  readonly aggregate: Aggregate;
  readonly description: string;
  /** The unit every stored value is in. */
  readonly unit: string;
  /** Other units a source may hand in, and how to reach the canonical one. */
  readonly accepts?: Readonly<Record<string, (value: number) => number>>;
}

const times =
  (factor: number) =>
  (value: number): number =>
    value * factor;
const same = (value: number): number => value;
const fahrenheit = (value: number): number => ((value - 32) * 5) / 9;
const fahrenheitDelta = (value: number): number => (value * 5) / 9;

const LB = 0.45359237;
const mass = {
  g: times(0.001),
  kg: same,
  lb: times(LB),
  st: times(6.35029318),
};
const length = {
  cm: times(0.01),
  ft: times(0.3048),
  in: times(0.0254),
  km: times(1000),
  m: same,
  mi: times(1609.344),
};
const energy = {
  Cal: same,
  cal: times(0.001),
  kJ: times(1 / 4.184),
  kcal: same,
};
const minutes = { h: times(60), min: same, s: times(1 / 60) };
const percent = { "%": same, ratio: times(100) };
const bpm = { "/min": same, bpm: same, "count/min": same };
const celsius = { "°C": same, "°F": fahrenheit, degC: same, degF: fahrenheit };

export const KINDS = {
  active_energy: {
    accepts: energy,
    aggregate: "sum",
    description: "Energy burned by activity, above resting.",
    unit: "kcal",
  },
  active_minutes: {
    accepts: minutes,
    aggregate: "sum",
    description:
      "Minutes of moderate or vigorous activity (Fitbit's active zone minutes, Apple's exercise minutes).",
    unit: "min",
  },
  basal_energy: {
    accepts: energy,
    aggregate: "sum",
    description: "Energy burned at rest.",
    unit: "kcal",
  },
  blood_glucose: {
    accepts: { "mg/dL": times(1 / 18.0156), "mmol/L": same },
    aggregate: "average",
    description: "Blood glucose.",
    unit: "mmol/L",
  },
  blood_pressure_diastolic: {
    accepts: { mmHg: same },
    aggregate: "average",
    description: "Diastolic blood pressure.",
    unit: "mmHg",
  },
  blood_pressure_systolic: {
    accepts: { mmHg: same },
    aggregate: "average",
    description: "Systolic blood pressure.",
    unit: "mmHg",
  },
  body_fat: {
    accepts: percent,
    aggregate: "latest",
    description: "Body fat as a share of body mass.",
    unit: "%",
  },
  body_temperature: {
    accepts: celsius,
    aggregate: "average",
    description: "Core body temperature.",
    unit: "°C",
  },
  body_water: {
    accepts: mass,
    aggregate: "latest",
    description: "Mass of the body's water.",
    unit: "kg",
  },
  bone_mass: {
    accepts: mass,
    aggregate: "latest",
    description: "Bone mass.",
    unit: "kg",
  },
  distance: {
    accepts: length,
    aggregate: "sum",
    description: "Distance walked, run or moved.",
    unit: "m",
  },
  fat_mass: {
    accepts: mass,
    aggregate: "latest",
    description: "Fat mass.",
    unit: "kg",
  },
  floors: {
    accepts: { count: same },
    aggregate: "sum",
    description: "Floors climbed.",
    unit: "count",
  },
  heart_rate: {
    accepts: bpm,
    aggregate: "average",
    description: "Heart rate at a moment or averaged over an interval.",
    unit: "bpm",
  },
  height: {
    accepts: length,
    aggregate: "latest",
    description: "Body height.",
    unit: "m",
  },
  hrv_rmssd: {
    accepts: { ms: same, s: times(1000) },
    aggregate: "average",
    description:
      "Heart rate variability as RMSSD (Fitbit, Health Connect, Withings).",
    unit: "ms",
  },
  hrv_sdnn: {
    accepts: { ms: same, s: times(1000) },
    aggregate: "average",
    description: "Heart rate variability as SDNN (Apple).",
    unit: "ms",
  },
  lean_mass: {
    accepts: mass,
    aggregate: "latest",
    description: "Fat-free mass.",
    unit: "kg",
  },
  mindful_minutes: {
    accepts: minutes,
    aggregate: "sum",
    description: "Minutes of mindfulness or breathing sessions.",
    unit: "min",
  },
  muscle_mass: {
    accepts: mass,
    aggregate: "latest",
    description: "Muscle mass.",
    unit: "kg",
  },
  respiratory_rate: {
    accepts: { "/min": same, "breaths/min": same, "count/min": same },
    aggregate: "average",
    description: "Breaths per minute.",
    unit: "breaths/min",
  },
  resting_heart_rate: {
    accepts: bpm,
    aggregate: "average",
    description: "Resting heart rate, usually one value a day.",
    unit: "bpm",
  },
  skin_temperature: {
    accepts: celsius,
    aggregate: "average",
    description: "Skin temperature.",
    unit: "°C",
  },
  skin_temperature_deviation: {
    accepts: {
      "°C": same,
      "°F": fahrenheitDelta,
      degC: same,
      degF: fahrenheitDelta,
    },
    aggregate: "average",
    description:
      "Skin or wrist temperature against the person's own baseline, usually measured in sleep.",
    unit: "°C",
  },
  spo2: {
    accepts: percent,
    aggregate: "average",
    description: "Blood oxygen saturation.",
    unit: "%",
  },
  steps: {
    accepts: { count: same },
    aggregate: "sum",
    description: "Steps.",
    unit: "count",
  },
  tooth_brushing: {
    accepts: { min: times(60), s: same },
    aggregate: "sum",
    description:
      "One tooth-brushing session per sample, its length in seconds; a day adds up the seconds, and the samples count the sessions. A brush's own numbers (coverage, pressure, score) go in the sample's details.",
    unit: "s",
  },
  total_energy: {
    accepts: energy,
    aggregate: "sum",
    description:
      "All energy burned, resting and active, where a source counts only the total.",
    unit: "kcal",
  },
  vo2_max: {
    accepts: { "mL/kg/min": same, "ml/(kg·min)": same, "ml/kg/min": same },
    aggregate: "latest",
    description: "Estimated maximal oxygen uptake.",
    unit: "ml/kg/min",
  },
  walking_heart_rate: {
    accepts: bpm,
    aggregate: "average",
    description: "Average heart rate while walking (Apple).",
    unit: "bpm",
  },
  wear_time: {
    accepts: minutes,
    aggregate: "sum",
    description:
      "Minutes a device was worn. A day with steps of 0 and wear time is a still day; a day with neither has no data.",
    unit: "min",
  },
  weight: {
    accepts: mass,
    aggregate: "latest",
    description: "Body weight.",
    unit: "kg",
  },
} as const satisfies Record<string, KindInfo>;

export type Kind = keyof typeof KINDS;

/** Whether a word is one of the kinds. */
export const isKind = (word: string): word is Kind =>
  Object.hasOwn(KINDS, word);

export const KIND_IDS: readonly Kind[] = Object.keys(KINDS)
  .filter(isKind)
  .toSorted();

const kindInfo = (kind: Kind): KindInfo => KINDS[kind];

/**
 * The value in the kind's canonical unit, or a failure with a sentence saying why not. A value without a unit is
 * taken as already canonical.
 */
export const toCanonical = (
  kind: Kind,
  value: number,
  unit: string | undefined
): Result.Result<number, string> => {
  const info = kindInfo(kind);
  if (unit === undefined || unit === info.unit) {
    return Result.succeed(value);
  }
  const convert = info.accepts?.[unit];
  if (convert === undefined) {
    const known = [info.unit, ...Object.keys(info.accepts ?? {})];
    return Result.fail(
      `${kind} is not given in ${unit}; it takes ${[...new Set(known)].join(", ")}`
    );
  }
  return Result.succeed(convert(value));
};

export const aggregateOf = (kind: Kind): Aggregate => kindInfo(kind).aggregate;
export const unitOf = (kind: Kind): string => kindInfo(kind).unit;
export const describe = (kind: Kind): string => kindInfo(kind).description;
