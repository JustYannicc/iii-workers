// The parts of an export this worker neither imports nor reads, because another route reaches
// them whole, each with a function anyway, so an agent that reaches for one learns where to go
// instead rather than finding nothing. Each always fails with NotOffered, naming the route.
import { Schema } from "effect";
import { NotOffered } from "health/contracts";
import { defineFunction } from "iii-effect/contract";
import type { WireSchema } from "iii-effect/contract";

import { ExportObject } from "./object.ts";

const PROVIDER = "apple-health";

/** What each of these functions fails with, by function id, for its handler. */
export const NOT_OFFERED = new Map<string, NotOffered>();

const offered = <O>(spec: {
  readonly id: string;
  readonly does: string;
  readonly title: string;
  readonly output: WireSchema<O>;
  readonly capability: string;
  readonly reason: string;
  readonly route: string;
}) => {
  const failure = new NotOffered({
    capability: spec.capability,
    provider: PROVIDER,
    reason: spec.reason,
    route: spec.route,
  });
  NOT_OFFERED.set(spec.id, failure);
  return defineFunction({
    title: spec.title,
    description: `${spec.does} Always fails with NotOffered: ${failure.message}`,
    error: NotOffered,
    id: spec.id,
    input: ExportObject,
    output: spec.output,
    readOnly: true,
  });
};

const Files = (description: string) =>
  Schema.Array(Schema.Struct({ file: Schema.String })).annotate({
    description,
  });

export const listWorkoutRoutes = offered({
  title: "List workout routes (not offered)",
  capability: "workout routes",
  does: "The GPS tracks of an export's workouts (workout-routes/*.gpx).",
  id: "apple-health::workout-routes::list",
  output: Schema.Struct({ routes: Files("The GPX files.") }),
  reason:
    "they are location tracks, not measurements of the body, and stay as GPX files in the export.zip in storage.",
  route:
    "a tool that reads GPX, given the export's workout-routes/*.gpx from storage::getObject",
});

export const listClinicalRecords = offered({
  title: "List health records (not offered)",
  capability: "clinical records",
  does: "The health records a provider shared into Apple Health (ClinicalRecord, clinical-records/*.json, export_cda.xml).",
  id: "apple-health::clinical-records::list",
  output: Schema.Struct({ records: Files("The FHIR documents.") }),
  reason:
    "they are copies of a provider's own FHIR and CDA documents, which the provider holds whole.",
  route: "the provider's patient portal, or its FHIR API",
});

export const listNestedRecords = offered({
  title: "List nested records (not offered)",
  capability: "the records inside a Correlation or a Workout",
  does: "The Records nested in an export's Correlations (blood pressure, food) and Workouts (heart rate during it).",
  id: "apple-health::nested-records::list",
  output: Schema.Struct({
    records: Schema.Array(Schema.Struct({ type: Schema.String })),
  }),
  reason:
    "they repeat top-level Records, which apple-health::import hands to the health layer.",
  route:
    "health::samples::list from the correlation's or the workout's start to its end",
});
