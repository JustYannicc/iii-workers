// Heart recordings: ECGs from a ScanWatch, Move ECG or BPM Core with their AFib result, the BPM
// Core's blood pressure and stethoscope result beside them, and one ECG's trace.
import { Schema } from "effect";
import { Instant } from "health/backend";
import { defineFunction } from "iii-effect/contract";

import {
  account,
  device,
  Failure,
  optional,
  pageInput,
  Paging,
} from "./shared.ts";

export const HeartRecording = Schema.Struct({
  afib: optional(
    Schema.Literals(["negative", "positive", "inconclusive"]),
    "The ECG's atrial fibrillation result."
  ),
  at: Instant,
  blood_pressure: optional(
    Schema.Struct({ diastolic: Schema.Finite, systolic: Schema.Finite }),
    "mmHg, when a BPM Core took it with the ECG."
  ),
  device,
  heart_rate: optional(Schema.Finite, "Average heart rate, bpm."),
  signal: optional(
    Schema.Int,
    "The ECG's signal id: pass it to withings::heart::get for the trace."
  ),
  valve_disease: optional(
    Schema.Int,
    "The BPM Core stethoscope's valvular heart disease result, as Withings' number."
  ),
});
export type Recording = typeof HeartRecording.Type;

export const listHeart = defineFunction({
  title: "List ECGs",
  description:
    "ECG recordings between two moments, each with its AFib result, average heart rate, and the BPM Core's blood pressure and stethoscope result where it took them.",
  error: Failure,
  id: "withings::heart::list",
  input: Schema.Struct({
    account,
    end: optional(Instant, "The last moment; now unless given."),
    start: optional(Instant, "The first moment; the beginning unless given."),
    ...pageInput,
  }),
  output: Schema.Struct({
    recordings: Schema.Array(HeartRecording),
    ...Paging,
  }),
  readOnly: true,
});

export const getHeart = defineFunction({
  title: "Read an ECG",
  description:
    "One ECG's trace in microvolts, with its sampling rate: 20 or 30 seconds at 300 or 500 Hz.",
  error: Failure,
  id: "withings::heart::get",
  input: Schema.Struct({
    account,
    signal: Schema.Int.check(Schema.isGreaterThan(0)).annotate({
      description: "The signal id from withings::heart::list.",
    }),
  }),
  output: Schema.Struct({
    device,
    heart_rate: optional(Schema.Finite, "Average heart rate, bpm."),
    hz: Schema.Finite.annotate({ description: "Samples a second." }),
    microvolts: Schema.Array(Schema.Finite),
    wear_position: optional(
      Schema.Literals(["right wrist", "left wrist", "right arm", "left arm"]),
      "Where the device was worn."
    ),
  }),
  readOnly: true,
});
