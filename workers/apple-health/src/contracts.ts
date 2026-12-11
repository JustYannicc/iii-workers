/* oxlint-disable max-classes-per-file, no-redeclare -- the failures are one-line tagged classes callers import from one place; a schema and its type share a name. */
// What the worker offers: an import of an Apple Health export into the health layer, run in the
// background, and its progress. Callers import this file (`apple-health/contracts`).
import { Schema } from "effect";
import { CallFailed, defineFunction } from "iii-effect/contract";

export class ImportRunning extends Schema.TaggedError<ImportRunning>()(
  "ImportRunning",
  { import: Schema.String }
) {
  override get message() {
    return `Import ${this.import} is still running; follow it with apple-health::imports::get.`;
  }
}

export class ImportRefused extends Schema.TaggedError<ImportRefused>()(
  "ImportRefused",
  { reason: Schema.String }
) {
  override get message() {
    return this.reason;
  }
}

export class NoSuchImport extends Schema.TaggedError<NoSuchImport>()(
  "NoSuchImport",
  { import: Schema.String }
) {
  override get message() {
    return `No import ${this.import}; apple-health::imports::list names them.`;
  }
}

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const Day = Schema.String.annotate({
  description: "A day in the person's own time zone, YYYY-MM-DD.",
});

export const Span = Schema.Struct({
  count: Count,
  first: Day,
  last: Day,
});

export const Status = Schema.Literals(["running", "done", "failed"]);

export const Progress = Schema.Struct({
  batches: Count.annotate({ description: "health::ingest calls made." }),
  by_kind: Schema.Record(Schema.String, Span).annotate({
    description:
      "Records handed in per kind, and sleep and workout, with the first and last day: what came over and for which years.",
  }),
  bytes_read: Count.annotate({ description: "Bytes of the file read so far." }),
  bytes_total: Schema.optionalKey(
    Count.annotate({ description: "The file's size, when known." })
  ),
  changed: Count.annotate({
    description:
      "Records the health layer found new or different; 0 on a second import of the same export.",
  }),
  exported: Schema.optionalKey(
    Schema.String.annotate({
      description: "When the export was made, as Apple wrote it.",
    })
  ),
  file: Schema.String.annotate({
    description: "The file's name, without its folder.",
  }),
  finished: Schema.optionalKey(Schema.String),
  from: Schema.Literals(["object", "path"]),
  import: Schema.String,
  reason: Schema.optionalKey(
    Schema.String.annotate({ description: "Why it failed." })
  ),
  records_seen: Count.annotate({
    description: "Top-level Records, Workouts and ActivitySummaries read.",
  }),
  records_sent: Count.annotate({
    description: "Records handed to health::ingest.",
  }),
  refusals: Schema.Array(Schema.String).annotate({
    description:
      "The first few reasons the health layer gave for refusing records.",
  }),
  refused: Count.annotate({
    description: "Records the health layer did not keep.",
  }),
  skipped_by_type: Schema.Record(Schema.String, Count).annotate({
    description:
      "Records not imported, by Apple type: types the layer has no kind for, units it does not take, and the skip_types setting.",
  }),
  sleep_sessions: Count,
  started: Schema.String,
  status: Status,
  workouts: Count,
  xml_errors: Count.annotate({
    description:
      "Problems the lenient XML reader stepped over (Apple's broken DTD, repeated attributes).",
  }),
});
export type Progress = typeof Progress.Type;

const ImportId = Schema.String.annotate({
  description: "The import's id, as apple-health::import returned it.",
});

export const importExport = defineFunction({
  description:
    "Starts importing an Apple Health export (export.zip, or the export.xml inside it) into the health layer, from iii's storage worker or a path on the worker's machine. Returns at once; follow it with apple-health::imports::get. Records keep their keys, so importing the same export again changes nothing; importing never deletes, so a record deleted or edited in Apple Health stays (health::sources::forget, then a new import, starts clean).",
  error: Schema.Union([ImportRunning, ImportRefused, CallFailed]),
  id: "apple-health::import",
  input: Schema.Struct({
    object: Schema.optionalKey(
      Schema.Struct({
        bucket: Schema.String,
        key: Schema.String,
      }).annotate({
        description: "The export as an object in iii's storage worker.",
      })
    ),
    path: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "An absolute path to the export on the machine the worker runs on.",
      })
    ),
  }),
  output: Schema.Struct({
    import: ImportId,
    status: Schema.Literal("running"),
  }),
});

export const getImport = defineFunction({
  description:
    "An import's progress: status, bytes read, records seen and sent, per kind the count with its first and last day, sleep sessions, workouts, and what was skipped by type.",
  error: Schema.Union([NoSuchImport, CallFailed]),
  id: "apple-health::imports::get",
  input: Schema.Struct({ import: ImportId }),
  output: Progress,
  readOnly: true,
});

export const listImports = defineFunction({
  description:
    "Every import this worker has run, newest first, with its progress.",
  error: CallFailed,
  id: "apple-health::imports::list",
  input: Schema.Struct({}),
  output: Schema.Struct({ imports: Schema.Array(Progress) }),
  readOnly: true,
});
