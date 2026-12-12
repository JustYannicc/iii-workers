// Withings' numeric codes in words: measure types, workout categories, sleep states, and the
// health layer's kind for each measure type it shares. Codes not listed here are passed on as
// numbers by Withings' own functions and left out of the health layer.
import { Predicate } from "effect";
import type { Kind, Stage } from "health/contracts";

interface MeasureType {
  readonly name: string;
  /** The health layer's kind, when the layer has one; every one of these is in its own unit. */
  readonly kind?: Kind;
}

/** Withings' measure types (Getmeas `meastype`), with the layer's kind where there is one. */
export const MEASURE_TYPES = new Map<number, MeasureType>([
  [1, { kind: "weight", name: "weight_kg" }],
  [4, { kind: "height", name: "height_m" }],
  [5, { kind: "lean_mass", name: "fat_free_mass_kg" }],
  [6, { kind: "body_fat", name: "fat_ratio_percent" }],
  [8, { kind: "fat_mass", name: "fat_mass_kg" }],
  [9, { kind: "blood_pressure_diastolic", name: "diastolic_mmhg" }],
  [10, { kind: "blood_pressure_systolic", name: "systolic_mmhg" }],
  [11, { kind: "heart_rate", name: "heart_pulse_bpm" }],
  [12, { kind: "body_temperature", name: "temperature_c" }],
  [54, { kind: "spo2", name: "spo2_percent" }],
  [71, { kind: "body_temperature", name: "body_temperature_c" }],
  [73, { kind: "skin_temperature", name: "skin_temperature_c" }],
  [76, { kind: "muscle_mass", name: "muscle_mass_kg" }],
  [77, { kind: "body_water", name: "hydration_kg" }],
  [88, { kind: "bone_mass", name: "bone_mass_kg" }],
  [91, { name: "pulse_wave_velocity_m_s" }],
  [123, { kind: "vo2_max", name: "vo2max_ml_kg_min" }],
  [130, { name: "atrial_fibrillation" }],
  [135, { name: "qrs_interval_ms" }],
  [136, { name: "pr_interval_ms" }],
  [137, { name: "qt_interval_ms" }],
  [138, { name: "corrected_qt_interval_ms" }],
  [139, { name: "atrial_fibrillation_ppg" }],
  [155, { name: "vascular_age" }],
  // Body Scan's nerve health: a score per foot and the higher of the two, the nerve response
  // score, and the electrochemical skin conductance they rest on.
  [158, { name: "nerve_health_score_left_foot" }],
  [159, { name: "nerve_health_score_right_foot" }],
  [167, { name: "nerve_health_score_feet" }],
  [168, { name: "extracellular_water_kg" }],
  [169, { name: "intracellular_water_kg" }],
  [170, { name: "visceral_fat" }],
  [196, { name: "nerve_response_score" }],
  [226, { name: "basal_metabolic_rate_kcal_day" }],
  [229, { name: "electrochemical_skin_conductance" }],
]);

/** The measure types the health layer takes, as Getmeas' `meastypes` list. */
export const LAYER_MEASURE_TYPES = [...MEASURE_TYPES]
  .flatMap(([code, type]) => (type.kind === undefined ? [] : [code]))
  .join(",");

/** Withings' workout categories, in the layer's lowercase words. */
const WORKOUTS = new Map<number, string>([
  [1, "walking"],
  [2, "running"],
  [3, "hiking"],
  [4, "skating"],
  [5, "bmx"],
  [6, "cycling"],
  [7, "swimming"],
  [8, "surfing"],
  [9, "kitesurfing"],
  [10, "windsurfing"],
  [11, "bodyboarding"],
  [12, "tennis"],
  [13, "table tennis"],
  [14, "squash"],
  [15, "badminton"],
  [16, "strength"],
  [17, "fitness"],
  [18, "elliptical"],
  [19, "pilates"],
  [20, "basketball"],
  [21, "soccer"],
  [22, "american football"],
  [23, "rugby"],
  [24, "volleyball"],
  [25, "water polo"],
  [26, "horse riding"],
  [27, "golf"],
  [28, "yoga"],
  [29, "dancing"],
  [30, "boxing"],
  [31, "fencing"],
  [32, "wrestling"],
  [33, "martial arts"],
  [34, "skiing"],
  [35, "snowboarding"],
  [36, "other"],
  [128, "no activity"],
  [187, "rowing"],
  [188, "zumba"],
  [191, "baseball"],
  [192, "handball"],
  [193, "hockey"],
  [194, "ice hockey"],
  [195, "climbing"],
  [196, "ice skating"],
  [272, "multi-sport"],
  [306, "indoor walking"],
  [307, "indoor running"],
  [308, "indoor cycling"],
]);

/** A workout category in words; one Withings has added since is `other`. */
export const activityOf = (category: number): string =>
  WORKOUTS.get(category) ?? "other";

/** Sleep Get's `state`, as the layer's stage; unknown states are left out. */
const STATES = new Map<number, Stage>([
  [0, "awake"],
  [1, "light"],
  [2, "deep"],
  [3, "rem"],
  // Sleep a person entered by hand, and sleep the device did not stage.
  [4, "asleep"],
  [5, "asleep"],
  [15, "out_of_bed"],
]);

export const stageOf = (state: number): Stage | undefined => STATES.get(state);

/** Model ids whose names Withings' sleep and workout answers leave out. */
const MODEL_NAMES = new Map<number, string>([[63, "Sleep Analyzer"]]);

/** The devices Heart v2 names by number. */
export const HEART_MODELS = new Map<number, string>([
  [44, "BPM Core"],
  [91, "Move ECG"],
]);

/** Heart v2's AFib classification in words. */
export const AFIB = ["negative", "positive", "inconclusive"] as const;

/** Heart v2's wear position in words. */
export const WEAR = [
  "right wrist",
  "left wrist",
  "right arm",
  "left arm",
] as const;

/** Sleep summaries say what kind of device made them, by number. */
const SLEEP_MODELS = new Map<number, string>([
  [16, "Withings tracker"],
  [32, "Withings sleep monitor"],
]);

/**
 * The device that made a record, by name: the name Withings gives, else its model id's name,
 * else what kind of device it was. The same device always gets the same name, so the layer keeps
 * each device (and data Withings imported from elsewhere, such as "GoogleFit tracker") apart.
 */
export const deviceOf = (
  model: string | number | null | undefined,
  modelId: number | null | undefined
): string => {
  if (Predicate.isString(model) && model.trim() !== "") {
    return model.trim().slice(0, 200);
  }
  const named =
    modelId === null || modelId === undefined
      ? undefined
      : MODEL_NAMES.get(modelId);
  if (named !== undefined) {
    return named;
  }
  const kind = Predicate.isNumber(model) ? SLEEP_MODELS.get(model) : undefined;
  if (kind !== undefined) {
    return kind;
  }
  return modelId === null || modelId === undefined
    ? "Withings"
    : `Withings model ${modelId}`;
};
