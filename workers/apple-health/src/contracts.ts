// What the worker offers: an import of an Apple Health export into the health layer, run in the
// background, its progress, and a way to stop it; the parts of the export the layer has no kind
// for, read from the export where they are; and a refusing function for the parts another route
// reaches. Callers import this file (`apple-health/contracts`).
import { Schema } from "effect";
import { CallFailed, defineFunction } from "iii-effect/contract";
import { takesOnly } from "person-approval/line";

import { ExportObject } from "./contracts/object.ts";
import { ImportNotRunning } from "./failures/import-not-running.ts";
import { ImportRefused } from "./failures/import-refused.ts";
import { ImportRunning } from "./failures/import-running.ts";
import { NoSuchImport } from "./failures/no-such-import.ts";

export { NotOffered } from "health/contracts";
export { EcgEntry, getEcg, listEcgs } from "./contracts/ecgs.ts";
export { ExportObject } from "./contracts/object.ts";
export {
  getCharacteristics,
  listAudiograms,
  listHrvBeats,
  listMetadata,
  listOtherRecords,
  listVisionPrescriptions,
  listWorkoutEvents,
} from "./contracts/reads.ts";
export {
  listClinicalRecords,
  listNestedRecords,
  listWorkoutRoutes,
  NOT_OFFERED,
} from "./contracts/refused.ts";
export { ExportUnreadable } from "./failures/export-unreadable.ts";
export { ImportNotRunning } from "./failures/import-not-running.ts";
export { ImportRefused } from "./failures/import-refused.ts";
export { ImportRunning } from "./failures/import-running.ts";
export { NoSuchEcg } from "./failures/no-such-ecg.ts";
export { NoSuchImport } from "./failures/no-such-import.ts";

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const Day = Schema.String.annotate({
  description: "A day in the person's own time zone, YYYY-MM-DD.",
});

export const Span = Schema.Struct({
  count: Count,
  first: Day,
  last: Day,
});

export const Status = Schema.Literals([
  "running",
  "done",
  "failed",
  "cancelled",
]).annotate({
  description:
    "running; done; failed (see failure and reason); cancelled by apple-health::imports::cancel. A failed or cancelled import is never resumed: import the export again, which starts at its beginning and hands in the same keys.",
});

/** Why an import failed, as a code a program can branch on; `reason` says it in words. */
export const Failure = Schema.Literals([
  "not_an_export",
  "cut_short",
  "unreadable",
  "read_failed",
  "health_unavailable",
  "interrupted",
  "inflated_too_large",
  "text_too_large",
  "attribute_too_large",
  "entity_declared",
  "too_deep",
  "too_many_attributes",
  "too_many_records",
  "too_many_xml_files",
  "sleep_too_large",
]).annotate({
  description:
    "not_an_export: no HealthData root. cut_short: the file ends before its last record. unreadable: a broken zip. read_failed: storage stopped answering or the object changed. health_unavailable: the health worker did not take a batch. interrupted: the worker stopped. The rest are the import's caps: inflated_too_large (max_xml_mib), text_too_large (1 MiB), attribute_too_large (4096 characters, a processing instruction's target included), entity_declared (an <!ENTITY in the DOCTYPE), too_deep (elements nested past 16), too_many_attributes (past 64 on one element), too_many_records (max_records), too_many_xml_files (past 16 XML files in the zip that may be the export), sleep_too_large (1 million sleep spans, or 1000 sources of sleep).",
});
export type FailureCode = typeof Failure.Type;

const KeyHash = Schema.String.annotate({
  description:
    "A hash of the bucket and key the import read: equal for two imports of the same object. The key itself is only in apple-health::import's answer.",
});

/** Said of what the worker that ran an import knows, and never puts in iii's state worker. */
const IN_MEMORY =
  "Known while the worker that ran the import runs; never kept in iii's state worker, so absent after a restart.";

export const Progress = Schema.Struct({
  batches: Count.annotate({ description: "health::ingest calls made." }),
  by_kind: Schema.optionalKey(
    Schema.Record(Schema.String, Span).annotate({
      description: `Records handed in per kind, and sleep and workout, with the first and last day: what came over and for which years. ${IN_MEMORY}`,
    })
  ),
  bytes_read: Count.annotate({
    description: "Bytes of the object read so far.",
  }),
  bytes_total: Count.annotate({ description: "The object's size." }),
  changed: Count.annotate({
    description:
      "Records the health layer found new or different; 0 on a second import of the same export.",
  }),
  exported: Schema.optionalKey(
    Schema.String.annotate({
      description: `When the export was made, as Apple wrote it. ${IN_MEMORY}`,
    })
  ),
  failure: Schema.optionalKey(Failure),
  finished: Schema.optionalKey(Schema.String),
  ignored_by_element: Schema.Record(Schema.String, Count).annotate({
    description:
      "Elements read and left in the export, by name: top-level ones (Correlation, Audiogram, VisionPrescription, ClinicalRecord, Me, and any other) and those inside a Record or Workout (Workout/WorkoutEvent, Record/HeartRateVariabilityMetadataList, Record/MetadataEntry other than HKTimeZone, Workout/WorkoutStatistics past 256 types in one workout). The functions named in the README read them from the export.",
  }),
  import: Schema.String,
  key_hash: KeyHash,
  reason: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "Why it failed, in words. After a restart, the sentence for its failure code.",
    })
  ),
  records_seen: Count.annotate({
    description:
      "Top-level Records, Workouts and ActivitySummaries read; capped by max_records.",
  }),
  records_sent: Count.annotate({
    description: "Records handed to health::ingest.",
  }),
  refusals: Schema.optionalKey(
    Schema.Array(Schema.String).annotate({
      description: `The first few reasons the health layer gave for refusing records. ${IN_MEMORY}`,
    })
  ),
  refused: Count.annotate({
    description: "Records the health layer did not keep.",
  }),
  skipped_by_type: Schema.optionalKey(
    Schema.Record(Schema.String, Count).annotate({
      description: `Records not imported, by Apple type: types the layer has no kind for, units it does not take, and the skip_types setting. ${IN_MEMORY}`,
    })
  ),
  sleep_nights_skipped: Count.annotate({
    description:
      "Nights of one source not imported for holding more than 5000 sleep spans; a real night has a few dozen. Their spans are counted in skipped_by_type.",
  }),
  sleep_sessions: Count,
  started: Schema.String,
  status: Status,
  workouts: Count,
  xml_bytes: Count.annotate({
    description:
      "Bytes of XML read so far: inflated from the zip, or the object itself. Capped by max_xml_mib.",
  }),
  xml_errors: Count.annotate({
    description:
      "Problems the lenient XML reader stepped over (Apple's broken DTD, repeated attributes).",
  }),
});
export type ImportProgress = typeof Progress.Type;

const ImportId = Schema.String.annotate({
  description: "The import's id, as apple-health::import returned it.",
});

export const importExport = defineFunction({
  title: "Import an Apple Health export",
  description:
    "Starts importing an Apple Health export (export.zip, or the export.xml inside it) into the health layer from an object in iii's storage worker, by bucket and key. Returns straight away. Observe apple-health::on-import-finished and check apple-health::imports::get. Records keep their keys, so importing the same export again changes nothing; importing never deletes, so a record deleted or edited in Apple Health stays (health::sources::forget, then a new import, starts clean).",
  error: Schema.Union([ImportRunning, ImportRefused, CallFailed]),
  id: "apple-health::import",
  input: takesOnly(ExportObject),
  // Writes the person's own history into their own health layer: nobody else sees it, and it
  // costs them nothing.
  onBehalf: "nobody_else",
  output: Schema.Struct({
    import: ImportId,
    key: Schema.String.annotate({
      description:
        "The key it reads, as given: only this answer holds it, never the progress, state or a log.",
    }),
    key_hash: KeyHash,
    status: Schema.Literal("running"),
  }),
});

export const cancelImport = defineFunction({
  title: "Stop an import",
  description:
    "Stops a running import where it is and marks it cancelled. Records already handed in stay in the layer. A cancelled import cannot be resumed: import the export again, which starts at its beginning and hands in the same keys, so nothing is counted twice.",
  error: Schema.Union([NoSuchImport, ImportNotRunning, CallFailed]),
  id: "apple-health::imports::cancel",
  input: takesOnly(Schema.Struct({ import: ImportId })),
  // Stops this worker's own import.
  onBehalf: "nobody_else",
  output: Progress,
});

export const getImport = defineFunction({
  title: "Check an import",
  description:
    "An import's progress: status, bytes read, records seen and sent, sleep sessions, workouts, and failure and reason when it failed; while the worker that ran it runs, also per kind the count with its first and last day, and what was skipped by type.",
  error: Schema.Union([NoSuchImport, CallFailed]),
  id: "apple-health::imports::get",
  input: Schema.Struct({ import: ImportId }),
  output: Progress,
  readOnly: true,
});

export const listImports = defineFunction({
  title: "List imports",
  description:
    "Every import this worker has run, newest first, with its progress.",
  error: CallFailed,
  id: "apple-health::imports::list",
  input: Schema.Struct({}),
  output: Schema.Struct({
    imports: Schema.Array(Progress),
    unreadable_imports: Count.annotate({
      description: "Saved progress records that could not be read.",
    }),
  }),
  readOnly: true,
});

const ImportFinished = Schema.Struct({
  changed: Count,
  event_id: Schema.String,
  import: ImportId,
  records_sent: Count,
  refused: Count,
  status: Schema.Literals(["done", "failed", "cancelled"]),
});

export const onImportFinished = defineFunction({
  title: "Apple Health import finished",
  description:
    "Raised when an import ends. Match input.import with the id from apple-health::import. Check apple-health::imports::get once the observer is active in case it ended earlier.",
  id: "apple-health::on-import-finished",
  input: ImportFinished,
  output: ImportFinished,
  private: true,
});
