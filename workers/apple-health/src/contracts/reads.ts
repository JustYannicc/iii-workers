// The parts of export.xml the health layer has no kind for, read from the export where they are,
// as the ECGs are: the export is the only way they leave the phone. Each read streams the XML from
// its start, through the same caps an import has, and stops once it has what was asked for; what
// it returns is Apple's own attributes, as written, so nothing the export holds is lost in
// translation.
import { Schema } from "effect";
import { Instant } from "health/contracts";
import { defineFunction } from "iii-effect/contract";

import { ExportUnreadable } from "../failures/export-unreadable.ts";
import { ExportObject } from "./object.ts";

const Apple = Schema.Record(Schema.String, Schema.String).annotate({
  description: "Every attribute of the element, by Apple's name, as written.",
});

const Child = Schema.Struct({
  attributes: Apple,
  path: Schema.String.annotate({
    description:
      "The element's name and, for one inside another, its parents' first: SensitivityPoint, WorkoutActivity/WorkoutEvent. Children follow their parent, in the export's order.",
  }),
});

const Element = Schema.Struct({
  attributes: Apple,
  children: Schema.Array(Child),
});

const Page = {
  limit: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ maximum: 200, minimum: 1 })).annotate({
      description: "The most to return; 50 unless given.",
    })
  ),
  offset: Schema.optionalKey(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
      description:
        "How many to pass over first, in the export's order: next_offset of the answer before.",
    })
  ),
};

const Window = {
  ...Page,
  from: Schema.optionalKey(
    Instant.annotate({ description: "Only those that start at or after this." })
  ),
  to: Schema.optionalKey(
    Instant.annotate({ description: "Only those that start before this." })
  ),
};

const nextOffset = Schema.optionalKey(
  Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
    description:
      "There are more: pass it as offset for the next page. Absent on the last page.",
  })
);

/** What every read says of how it reads, for its description. */
const STREAMS =
  "Streams export.xml from its start through an import's caps, one read at a time per worker, and stops once the page is full: every page, the next one included, is a pass from the start, so on a large export a page from the end of the file takes as long as an import takes to read it. Give the call a long timeout and a large limit; the worker stops a read after read_seconds (15 minutes unless set) or read_max_mib of XML (2 GiB unless set) with ExportUnreadable. A page holds at most about 4 million characters of attributes: one that would hold more ends early, with next_offset, and one element larger than that alone fails with ExportUnreadable.";

export const getCharacteristics = defineFunction({
  title: "Show your personal details",
  description:
    "The Me characteristics in an Apple Health export: date of birth, biological sex, blood type and skin type as Apple wrote them, with every other attribute of Me. Me is near the start of export.xml, so this reads only the first part of the export. found is false when the export has none.",
  error: ExportUnreadable,
  id: "apple-health::characteristics::get",
  input: ExportObject,
  output: Schema.Struct({
    attributes: Apple,
    biological_sex: Schema.optionalKey(Schema.String),
    blood_type: Schema.optionalKey(Schema.String),
    date_of_birth: Schema.optionalKey(Schema.String),
    found: Schema.Boolean,
    skin_type: Schema.optionalKey(Schema.String),
  }),
  readOnly: true,
});

export const listAudiograms = defineFunction({
  title: "List hearing tests",
  description: `The hearing tests (Audiogram) in an Apple Health export: each test's attributes (dates, source) and its points (SensitivityPoint: frequency, and each ear's threshold, unit and masking), with any metadata, in the export's order. ${STREAMS}`,
  error: ExportUnreadable,
  id: "apple-health::audiograms::list",
  input: Schema.Struct({ ...ExportObject.fields, ...Page }),
  output: Schema.Struct({
    audiograms: Schema.Array(Element),
    next_offset: nextOffset,
  }),
  readOnly: true,
});

export const listVisionPrescriptions = defineFunction({
  title: "List glasses and lens prescriptions",
  description: `The glasses and contact lens prescriptions (VisionPrescription) in an Apple Health export: each one's attributes (type, date issued, expiry) and its parts (RightEye, LeftEye: sphere, cylinder, axis, add and the rest; attachments; metadata), in the export's order. ${STREAMS}`,
  error: ExportUnreadable,
  id: "apple-health::vision-prescriptions::list",
  input: Schema.Struct({ ...ExportObject.fields, ...Page }),
  output: Schema.Struct({
    next_offset: nextOffset,
    prescriptions: Schema.Array(Element),
  }),
  readOnly: true,
});

export const listHrvBeats = defineFunction({
  title: "List heartbeats behind the variability",
  description: `The beat-to-beat lists behind an Apple Watch's heart rate variability readings (HeartRateVariabilityMetadataList): per HRV Record its attributes (dates, SDNN value and unit, source, device) and every beat (InstantaneousBeatsPerMinute: bpm, and the time of day as Apple wrote it). The layer keeps the SDNN value as hrv_sdnn; the beats are only here. ${STREAMS}`,
  error: ExportUnreadable,
  id: "apple-health::hrv-beats::list",
  input: Schema.Struct({ ...ExportObject.fields, ...Window }),
  output: Schema.Struct({
    next_offset: nextOffset,
    readings: Schema.Array(
      Schema.Struct({ beats: Schema.Array(Apple), record: Apple })
    ),
  }),
  readOnly: true,
});

export const listWorkoutEvents = defineFunction({
  title: "List what happened in workouts",
  description: `What happened inside each workout of an Apple Health export: its events (WorkoutEvent: pauses, resumes, laps, segments, markers) and activities (WorkoutActivity: the legs of a multisport workout, each with its own events, statistics and metadata), with the workout's attributes to place them. The layer keeps the workout's totals; these are only here. ${STREAMS}`,
  error: ExportUnreadable,
  id: "apple-health::workout-events::list",
  input: Schema.Struct({ ...ExportObject.fields, ...Window }),
  output: Schema.Struct({
    next_offset: nextOffset,
    workouts: Schema.Array(
      Schema.Struct({ events: Schema.Array(Child), workout: Apple })
    ),
  }),
  readOnly: true,
});

export const listMetadata = defineFunction({
  title: "List details Apple keeps on records",
  description: `The metadata Apple keeps on records, workouts and correlations (MetadataEntry: motion context, whether a person entered it, indoor or outdoor, weather, average METs, a food's name and the rest), with the element's attributes to place it. Only elements that carry metadata, HKTimeZone included. type narrows it to one Apple type or workout activity, such as HKQuantityTypeIdentifierHeartRate. ${STREAMS}`,
  error: ExportUnreadable,
  id: "apple-health::metadata::list",
  input: Schema.Struct({
    ...ExportObject.fields,
    ...Window,
    type: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "An Apple type (type) or workout activity (workoutActivityType), as written.",
      })
    ),
  }),
  output: Schema.Struct({
    elements: Schema.Array(
      Schema.Struct({
        attributes: Apple,
        element: Schema.String.annotate({
          description: "Record, Workout or Correlation.",
        }),
        metadata: Schema.Array(
          Schema.Struct({ key: Schema.String, value: Schema.String })
        ),
      })
    ),
    next_offset: nextOffset,
  }),
  readOnly: true,
});

export const listOtherRecords = defineFunction({
  title: "List records of other kinds",
  description: `Records of Apple types the health layer has no kind for (nutrition, hearing exposure, cycle tracking, symptoms, stand hours, walking metrics, medications, state of mind and any other), which an import counts in skipped_by_type and leaves: each one's attributes (type, value, unit, dates, source, device) and what is inside it (metadata, nested lists), in the export's order. type narrows it to one Apple type, mapped or not. ${STREAMS}`,
  error: ExportUnreadable,
  id: "apple-health::other-records::list",
  input: Schema.Struct({
    ...ExportObject.fields,
    ...Window,
    type: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "One Apple type, as written, such as HKQuantityTypeIdentifierDietaryWater; without it, every type the layer has no kind for.",
      })
    ),
  }),
  output: Schema.Struct({
    next_offset: nextOffset,
    records: Schema.Array(Element),
  }),
  readOnly: true,
});
