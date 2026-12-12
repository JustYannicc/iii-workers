// One import as it runs: the export streamed through the reader a step at a time, its records
// handed to health::ingest in batches, one after the other (the stream waits for each answer), and
// what came of it counted on the run. A step reports at most as many elements as the batch has
// room for, so no more than `batch_size` records ever wait. Refusals are counted, never fatal; the
// health worker not answering is tried again a few times, then ends the run.
import type { Duration, Types } from "effect";
import { Effect, Schedule, Stream } from "effect";
import { ingest } from "health/contracts";
import type {
  HealthRecord,
  RecordsRefused,
  StoreUnavailable,
} from "health/contracts";
import { call } from "iii-effect";
import type { CallFailed } from "iii-effect/contract";

import type { FailureCode, ImportProgress } from "./contracts.ts";
import { ImportElements, MAX_RECORDS_PER_ELEMENT } from "./elements.ts";
import { ExportCutShortError } from "./failures/cut-short.ts";
import { NotAnExportError } from "./failures/not-an-export.ts";
import { RunFailed } from "./failures/run-failed.ts";
import { LimitExceededError } from "./limits.ts";
import { ExportReader } from "./reader.ts";
import type { Next } from "./reader.ts";
import { Translator } from "./records.ts";
import type { TranslateOptions } from "./records.ts";
import type { Source } from "./source.ts";
import { byName, Tally } from "./tally.ts";

export type ReadOptions = TranslateOptions & {
  /** Records per batch; at least MAX_RECORDS_PER_ELEMENT. */
  readonly batchSize: number;
  /** The most XML read, inflated or not, before the import stops. */
  readonly maxXmlBytes: number;
  /** The most top-level records read before the import stops. */
  readonly maxRecords: number;
  /** The first wait before a batch is handed in again; doubles each time. */
  readonly retryBase: Duration.Input;
};

const MAX_REFUSALS = 5;
/** Codes that say the batch itself was refused: counted, not tried again. */
const REFUSED_CODES = new Set(["invalid_input", "denied", "held"]);

/** A failure the health worker may get over: tried again, then fatal. */
const transient = (error: CallFailed | RecordsRefused | StoreUnavailable) =>
  error._tag === "StoreUnavailable" ||
  (error._tag === "CallFailed" && !REFUSED_CODES.has(error.code));

const codeOf = (error: Error): FailureCode => {
  if (error instanceof LimitExceededError) {
    return error.code;
  }
  if (error instanceof NotAnExportError) {
    return "not_an_export";
  }
  return error instanceof ExportCutShortError ? "cut_short" : "unreadable";
};

/** A step of the reader, with what it throws as the run's failure. */
const tryRead = <A>(read: () => A) =>
  Effect.try({
    catch: (thrown) =>
      thrown instanceof Error
        ? new RunFailed({ cause: codeOf(thrown), reason: thrown.message })
        : new RunFailed({
            cause: "unreadable",
            reason: "The export could not be read.",
          }),
    try: read,
  });

/**
 * What the wide event says of a run: totals only. Not per kind or per Apple type, which say what
 * a person tracks, and not the names of the elements left, only how many there were and how many
 * names; those are in the progress, and the names in state.
 */
export interface RunSummary {
  readonly batches: number;
  readonly kinds: number;
  readonly bytes_read: number;
  readonly changed: number;
  readonly duration_ms: number;
  readonly failure?: FailureCode;
  /** Elements read and left in the export. */
  readonly ignored_elements: number;
  /** How many names those elements had. */
  readonly ignored_names: number;
  readonly records_seen: number;
  readonly records_sent: number;
  readonly refused: number;
  readonly skipped: number;
  readonly sleep_nights_skipped: number;
  readonly sleep_sessions: number;
  readonly status: ImportProgress["status"];
  readonly workouts: number;
  readonly xml_bytes: number;
  readonly xml_errors: number;
}

const total = (counts: ReadonlyMap<string, number>): number =>
  [...counts.values()].reduce((sum, count) => sum + count, 0);

export class Run {
  status: ImportProgress["status"] = "running";
  bytesRead = 0;
  recordsSent = 0;
  refused = 0;
  changed = 0;
  batches = 0;
  finished: string | undefined;
  reason: string | undefined;
  failure: FailureCode | undefined;
  tally = new Tally();
  readonly refusals: string[] = [];
  readonly started = new Date();
  /** The most records that waited for health::ingest at once. */
  peakPending = 0;

  readonly id: string;
  readonly keyHash: string;
  readonly size: number;

  constructor(id: string, source: Pick<Source, "keyHash" | "size">) {
    this.id = id;
    this.keyHash = source.keyHash;
    this.size = source.size;
  }

  snapshot(): ImportProgress {
    const { tally } = this;
    const progress: Types.Mutable<ImportProgress> = {
      batches: this.batches,
      by_kind: structuredClone(byName(tally.byKind)),
      bytes_read: this.bytesRead,
      bytes_total: this.size,
      changed: this.changed,
      ignored_by_element: byName(tally.ignoredByElement),
      import: this.id,
      key_hash: this.keyHash,
      records_seen: tally.recordsSeen,
      records_sent: this.recordsSent,
      refusals: [...this.refusals],
      refused: this.refused,
      skipped_by_type: byName(tally.skippedByType),
      sleep_nights_skipped: tally.sleepNightsSkipped,
      sleep_sessions: tally.sleepSessions,
      started: this.started.toISOString(),
      status: this.status,
      workouts: tally.workouts,
      xml_bytes: tally.xmlBytes,
      xml_errors: tally.xmlErrors,
    };
    if (this.failure !== undefined) {
      progress.failure = this.failure;
    }
    if (tally.exported !== undefined) {
      progress.exported = tally.exported;
    }
    if (this.finished !== undefined) {
      progress.finished = this.finished;
    }
    if (this.reason !== undefined) {
      progress.reason = this.reason;
    }
    return progress;
  }

  /** Counts only, for the wide event: no day, value, kind, type or element name; the failure's code when it failed. */
  summary(): RunSummary {
    const { tally } = this;
    const summary: Types.Mutable<RunSummary> = {
      batches: this.batches,
      bytes_read: this.bytesRead,
      changed: this.changed,
      duration_ms: Date.now() - this.started.getTime(),
      ignored_elements: total(tally.ignoredByElement),
      ignored_names: tally.ignoredByElement.size,
      kinds: tally.byKind.size,
      records_seen: tally.recordsSeen,
      records_sent: this.recordsSent,
      refused: this.refused,
      skipped: total(tally.skippedByType),
      sleep_nights_skipped: tally.sleepNightsSkipped,
      sleep_sessions: tally.sleepSessions,
      status: this.status,
      workouts: tally.workouts,
      xml_bytes: tally.xmlBytes,
      xml_errors: tally.xmlErrors,
    };
    if (this.failure !== undefined) {
      summary.failure = this.failure;
    }
    return summary;
  }

  private refuse(count: number, reason: string): void {
    this.refused += count;
    if (
      this.refusals.length < MAX_REFUSALS &&
      !this.refusals.includes(reason)
    ) {
      this.refusals.push(reason.slice(0, 300));
    }
  }

  /** Hand one batch to the health layer, waiting for its answer. */
  send(batch: readonly HealthRecord[], retryBase: Duration.Input) {
    return call(ingest, { records: batch }, { timeout: "2 minutes" }).pipe(
      Effect.retry({
        schedule: Schedule.exponential(retryBase),
        times: 4,
        while: transient,
      }),
      Effect.matchEffect({
        onFailure: (error) => {
          if (transient(error)) {
            return Effect.fail(
              new RunFailed({
                cause: "health_unavailable",
                reason: `The health worker did not take a batch after five attempts: ${error.message}`,
              })
            );
          }
          this.refuse(batch.length, error.message);
          return Effect.void;
        },
        onSuccess: (answer) =>
          Effect.sync(() => {
            this.changed += answer.changed;
            for (const refusal of answer.refused) {
              this.refuse(1, refusal.reason);
            }
          }),
      }),
      Effect.ensuring(
        Effect.sync(() => {
          this.batches += 1;
          this.recordsSent += batch.length;
        })
      )
    );
  }

  /**
   * Read the export through and hand in every record. `saved` is called after each batch, to
   * keep the progress where it outlives the process.
   */
  read<R>(
    source: Pick<Source, "bytes">,
    options: ReadOptions,
    saved: Effect.Effect<void, never, R>
  ) {
    const pending: HealthRecord[] = [];
    const translator = new Translator(options, (record) => {
      pending.push(record);
      this.peakPending = Math.max(this.peakPending, pending.length);
    });
    const reader = new ExportReader(
      translator.tally,
      new ImportElements(translator, options.maxRecords),
      { bytes: options.maxXmlBytes, setting: "max_xml_mib" }
    );
    this.tally = translator.tally;
    const room = () => options.batchSize - pending.length;
    /** Hand in what waits, before a step could take it past the batch. */
    const makeRoom = Effect.suspend(() =>
      room() >= MAX_RECORDS_PER_ELEMENT || pending.length === 0
        ? Effect.void
        : this.send(pending.splice(0), options.retryBase).pipe(
            Effect.andThen(saved)
          )
    );
    /** Step the reader until it needs `until`. */
    const stepUntil = (until: Next) =>
      Effect.suspend(() => {
        let next: Next = "step";
        return Effect.whileLoop({
          body: () =>
            makeRoom.pipe(
              Effect.andThen(
                tryRead(() =>
                  reader.step(Math.floor(room() / MAX_RECORDS_PER_ELEMENT))
                )
              )
            ),
          step: (stepped) => {
            next = stepped;
          },
          while: () => next !== until && next !== "done",
        });
      });
    const nights = translator.finish();
    let nightsLeft = true;
    /** Sleep, night by night, each handed on before the batch is full. */
    const sleep = Effect.whileLoop({
      body: () =>
        makeRoom.pipe(
          Effect.andThen(
            tryRead(() => {
              let more = true;
              for (let left = room(); left > 0 && more; left -= 1) {
                more = nights.next().done !== true;
              }
              return more;
            })
          )
        ),
      step: (more) => {
        nightsLeft = more;
      },
      while: () => nightsLeft,
    });
    const flush = Effect.suspend(() =>
      pending.length === 0
        ? Effect.void
        : this.send(pending.splice(0), options.retryBase).pipe(
            Effect.andThen(saved)
          )
    );
    return source.bytes.pipe(
      Stream.mapError(
        (failure) =>
          new RunFailed({ cause: "read_failed", reason: failure.reason })
      ),
      Stream.runForEach((chunk) =>
        Effect.sync(() => {
          this.bytesRead += chunk.byteLength;
          reader.push(chunk);
        }).pipe(Effect.andThen(stepUntil("input")))
      ),
      Effect.andThen(
        Effect.sync(() => {
          reader.end();
        })
      ),
      Effect.andThen(stepUntil("done")),
      Effect.andThen(sleep),
      Effect.andThen(flush)
    );
  }
}
