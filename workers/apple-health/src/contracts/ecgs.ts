// The ECGs an Apple Watch recorded, read from the export: they are files of their own in the zip
// (`electrocardiograms/*.csv`), which the health layer has no kind for, so they are read where
// they are, by ranged reads of the export object, and never handed to the layer.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { ExportUnreadable } from "../failures/export-unreadable.ts";
import { NoSuchEcg } from "../failures/no-such-ecg.ts";
import { ExportObject } from "./object.ts";

const EcgName = Schema.String.annotate({
  description:
    "The ECG's file name in the export, such as ecg_2024-03-10.csv, as apple-health::ecgs::list names it.",
});

export const EcgEntry = Schema.Struct({
  bytes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
    description: "The CSV's size.",
  }),
  day: Schema.optionalKey(
    Schema.String.annotate({
      description: "The day it was recorded, YYYY-MM-DD, from its file name.",
    })
  ),
  ecg: EcgName,
});

export const listEcgs = defineFunction({
  title: "List ECGs",
  description:
    "The ECGs (electrocardiograms) an Apple Watch recorded, as an Apple Health export.zip in iii's storage worker holds them: each one's name and day, by name, a page at a time. Reads only the zip's directory, by ranged reads, however large the export. The health layer has no kind for ECGs, so this, with apple-health::ecgs::get, is where they are read.",
  error: Schema.Union([ExportUnreadable]),
  id: "apple-health::ecgs::list",
  input: Schema.Struct({
    ...ExportObject.fields,
    limit: Schema.optionalKey(
      Schema.Int.check(
        Schema.isBetween({ maximum: 1000, minimum: 1 })
      ).annotate({ description: "The most to return; 100 unless given." })
    ),
    offset: Schema.optionalKey(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
        description:
          "How many to pass over first, by name: next_offset of the answer before.",
      })
    ),
  }),
  output: Schema.Struct({
    ecgs: Schema.Array(EcgEntry),
    next_offset: Schema.optionalKey(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
        description:
          "There are more: pass it as offset for the next page. Absent on the last page.",
      })
    ),
  }),
  readOnly: true,
});

const optionalText = (description: string) =>
  Schema.optionalKey(Schema.String.annotate({ description }));

// Even 25 bytes per JSON number and separator leave room for the header.
export const SAMPLE_LIMIT = 3600;

export const getEcg = defineFunction({
  title: "Read an ECG",
  description:
    "One ECG from an Apple Health export.zip in iii's storage worker: when it was recorded, Apple's classification (such as Sinus Rhythm or Atrial Fibrillation), the symptoms the person noted, the device, the sampling rate, and a page of voltage samples in order. Pass next_offset as offset until it is absent. The CSV's name and date of birth lines are never returned. Fields Apple wrote in another language than English are left out; the voltages are always there.",
  error: Schema.Union([ExportUnreadable, NoSuchEcg]),
  id: "apple-health::ecgs::get",
  input: Schema.Struct({
    ...ExportObject.fields,
    ecg: EcgName,
    limit: Schema.optionalKey(
      Schema.Int.check(
        Schema.isBetween({ minimum: 1, maximum: SAMPLE_LIMIT })
      ).annotate({
        description: `Samples per page, up to ${SAMPLE_LIMIT} (the default).`,
      })
    ),
    offset: Schema.optionalKey(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
        description: "Number of voltage samples to skip. Starts at zero.",
      })
    ),
  }),
  output: Schema.Struct({
    classification: optionalText("Apple's classification of the rhythm."),
    device: optionalText("The Watch that recorded it, such as Watch6,2."),
    ecg: EcgName,
    lead: optionalText("The lead, such as Lead I."),
    next_offset: Schema.optionalKey(
      Schema.Int.annotate({
        description: "Offset of the next sample, absent at the end.",
      })
    ),
    recorded: optionalText(
      "When it was recorded, as Apple wrote it, with the phone's offset."
    ),
    sample_rate_hz: Schema.optionalKey(
      Schema.Finite.annotate({ description: "Voltage samples per second." })
    ),
    software_version: optionalText("The ECG app's version."),
    symptoms: optionalText("The symptoms the person noted, if any."),
    unit: optionalText("The voltages' unit, as Apple wrote it (µV)."),
    voltages: Schema.Array(Schema.Finite).annotate({
      description: "This page of samples, in order, at sample_rate_hz.",
    }),
  }),
  readOnly: true,
});
