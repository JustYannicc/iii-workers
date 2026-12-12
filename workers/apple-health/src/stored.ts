// What an import keeps in iii's state worker, so it outlives the process as a record: its status,
// its byte and record totals, the elements it left by name, a hash of the object's bucket and key,
// and its failure code; nothing that is health data, and never the key itself. The stock
// state worker's SDK copies each call's input and output into the engine's traces unless its own
// process turns that off, so what is written there may be read there. Days per kind, the export's
// date, counts per kind and per Apple type (which say what a person tracks), and the health
// layer's refusals (which may quote a record) stay in this process's memory.
import { Schema } from "effect";
import type { Types } from "effect";

import { Failure, Status } from "./contracts.ts";
import type { FailureCode, ImportProgress } from "./contracts.ts";

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

export const Stored = Schema.Struct({
  batches: Count,
  bytes_read: Count,
  bytes_total: Count,
  changed: Count,
  failure: Schema.optionalKey(Failure),
  /** When the import ended: this worker's clock, not the export's. */
  finished: Schema.optionalKey(Schema.String),
  /** Elements left in the export, by Apple's element name (Audiogram, Workout/WorkoutEvent): what an export holds, not what a person tracks. */
  ignored_by_element: Schema.Record(Schema.String, Count),
  import: Schema.String,
  /** A hash of the bucket and key, never the key. */
  key_hash: Schema.String,
  records_seen: Count,
  records_sent: Count,
  refused: Count,
  sleep_nights_skipped: Count,
  sleep_sessions: Count,
  /** When the import started: this worker's clock, not the export's. */
  started: Schema.String,
  status: Status,
  workouts: Count,
  xml_bytes: Count,
  xml_errors: Count,
});
export type StoredImport = typeof Stored.Type;

/** What a stored import's `reason` says, by its failure code: a sentence that quotes nothing. */
export const REASONS: Readonly<Record<FailureCode, string>> = {
  attribute_too_large:
    "An attribute, a name or a processing instruction's target in the export is longer than 4096 characters; Apple writes none. This is not an Apple Health export, or it is damaged.",
  cut_short:
    "The export ends before its last record: the file was cut short. Make or copy the export again and import it whole.",
  entity_declared:
    "The export's DOCTYPE declares an entity; Apple's never does. This is not an Apple Health export as the Health app writes it.",
  health_unavailable:
    "The health worker did not take a batch after five attempts. Import the same export again; records keep their keys.",
  inflated_too_large:
    "The export's XML is larger than the max_xml_mib setting. If this is a real export, raise max_xml_mib and import it again.",
  interrupted:
    "The worker stopped while this import ran. Import the same export again: records keep their keys, so nothing is counted twice.",
  not_an_export:
    "No Apple Health export found: expected export.zip from the Health app, or the export.xml inside it.",
  read_failed:
    "storage::getObject failed four times running, or the object changed while it was read. Import it again when it is whole.",
  too_deep:
    "Elements in the export nest more than 16 deep; Apple's nest four. This is not an Apple Health export, or it is damaged.",
  too_many_attributes:
    "An element in the export has more than 64 attributes; Apple's widest has about twenty. This is not an Apple Health export, or it is damaged.",
  too_many_records:
    "The export holds more records than the max_records setting. If this is a real export, raise max_records and import it again.",
  too_many_xml_files:
    "The zip holds more than 16 XML files that may be the export; Apple's holds one. This is not an Apple Health export as the Health app writes it.",
  sleep_too_large:
    "The export holds more sleep spans, or sleep from more sources, than an import groups into nights. Skip them with the skip_types setting (HKCategoryTypeIdentifierSleepAnalysis) to import the rest.",
  text_too_large:
    "A text node in the export is longer than 1 MiB; Apple writes none. This is not an Apple Health export, or it is damaged.",
  unreadable: "The export could not be read: a broken zip.",
};

/** The part of a progress that state holds. */
export const toStored = (progress: ImportProgress): StoredImport => {
  const stored: Types.Mutable<StoredImport> = {
    batches: progress.batches,
    bytes_read: progress.bytes_read,
    bytes_total: progress.bytes_total,
    changed: progress.changed,
    ignored_by_element: progress.ignored_by_element,
    import: progress.import,
    key_hash: progress.key_hash,
    records_seen: progress.records_seen,
    records_sent: progress.records_sent,
    refused: progress.refused,
    sleep_nights_skipped: progress.sleep_nights_skipped,
    sleep_sessions: progress.sleep_sessions,
    started: progress.started,
    status: progress.status,
    workouts: progress.workouts,
    xml_bytes: progress.xml_bytes,
    xml_errors: progress.xml_errors,
  };
  if (progress.failure !== undefined) {
    stored.failure = progress.failure;
  }
  if (progress.finished !== undefined) {
    stored.finished = progress.finished;
  }
  return stored;
};

/** Why a stored import was cancelled. */
export const CANCELLED =
  "Cancelled with apple-health::imports::cancel. Records handed in before it stay. It cannot be resumed: import the export again, which starts at its beginning and hands in the same keys.";

/** A stored import as progress: what memory alone knew is absent, and its reason is its code's. */
export const fromStored = (stored: StoredImport): ImportProgress => {
  if (stored.failure !== undefined) {
    return { ...stored, reason: REASONS[stored.failure] };
  }
  return stored.status === "cancelled"
    ? { ...stored, reason: CANCELLED }
    : stored;
};

export const decodeStored = Schema.decodeUnknownOption(Stored);
