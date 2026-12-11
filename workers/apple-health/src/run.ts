/* oxlint-disable max-classes-per-file -- the run and the one way it fails. */
// One import as it runs: the export streamed through the reader, its records handed to
// health::ingest in batches, one after the other (the stream waits for each answer), and what
// came of it counted on the run. Refusals are counted, never fatal; the health worker not
// answering is tried again a few times, then ends the run.
import type { Duration } from "effect";
import { Effect, Schedule, Schema, Stream } from "effect";
import { constVoid } from "effect/Function";
import { ingest } from "health/contracts";
import type {
  HealthRecord,
  RecordsRefused,
  StoreUnavailable,
} from "health/contracts";
import { call } from "iii-effect";
import type { CallFailed } from "iii-effect/contract";

import type { Progress } from "./contracts.ts";
import { ExportReader } from "./reader.ts";
import type { TranslateOptions } from "./records.ts";
import type { Source } from "./source.ts";
import { Tally } from "./tally.ts";

/** The run ended before the export was read through. */
export class RunFailed extends Schema.TaggedError<RunFailed>()("RunFailed", {
  /** What a person reads in the progress. */
  reason: Schema.String,
  /** What the wide event may say: a tag or a code, never a value. */
  cause: Schema.String,
}) {}

export type ReadOptions = TranslateOptions & {
  readonly batchSize: number;
  /** The first wait before a batch is handed in again; doubles each time. */
  readonly retryBase: Duration.Input;
};

const PROVIDER = "apple-health";
const MAX_REFUSALS = 5;
/** Codes that say the batch itself was refused: counted, not tried again. */
const REFUSED_CODES = new Set(["invalid_input", "denied", "held"]);

/** A failure the health worker may get over: tried again, then fatal. */
const transient = (error: CallFailed | RecordsRefused | StoreUnavailable) =>
  error._tag === "StoreUnavailable" ||
  (error._tag === "CallFailed" && !REFUSED_CODES.has(error.code));

const unreadable = (error: unknown) =>
  new RunFailed({
    cause: error instanceof Error ? error.name : "Unknown",
    reason:
      error instanceof Error ? error.message : "The export could not be read.",
  });

export class Run {
  status: Progress["status"] = "running";
  bytesRead = 0;
  recordsSent = 0;
  refused = 0;
  changed = 0;
  batches = 0;
  finished: string | undefined;
  reason: string | undefined;
  tally = new Tally();
  readonly refusals: string[] = [];
  readonly started = new Date();

  readonly id: string;
  readonly from: Progress["from"];
  readonly file: string;
  readonly size: number | undefined;

  constructor(id: string, source: Pick<Source, "file" | "from" | "size">) {
    this.id = id;
    this.from = source.from;
    this.file = source.file;
    this.size = source.size;
  }

  snapshot(): Progress {
    const { tally } = this;
    return {
      batches: this.batches,
      by_kind: structuredClone(tally.byKind),
      bytes_read: this.bytesRead,
      changed: this.changed,
      file: this.file,
      from: this.from,
      import: this.id,
      records_seen: tally.recordsSeen,
      records_sent: this.recordsSent,
      refusals: [...this.refusals],
      refused: this.refused,
      skipped_by_type: { ...tally.skippedByType },
      sleep_sessions: tally.sleepSessions,
      started: this.started.toISOString(),
      status: this.status,
      workouts: tally.workouts,
      xml_errors: tally.xmlErrors,
      ...(this.size === undefined ? {} : { bytes_total: this.size }),
      ...(tally.exported === undefined ? {} : { exported: tally.exported }),
      ...(this.finished === undefined ? {} : { finished: this.finished }),
      ...(this.reason === undefined ? {} : { reason: this.reason }),
    };
  }

  /** Counts only, for the wide event: no day, value or name. */
  summary() {
    const { tally } = this;
    return {
      batches: this.batches,
      by_kind: Object.fromEntries(
        Object.entries(tally.byKind).map(([kind, span]) => [kind, span.count])
      ),
      bytes_read: this.bytesRead,
      changed: this.changed,
      duration_ms: Date.now() - this.started.getTime(),
      records_seen: tally.recordsSeen,
      records_sent: this.recordsSent,
      refused: this.refused,
      skipped_by_type: { ...tally.skippedByType },
      sleep_sessions: tally.sleepSessions,
      status: this.status,
      workouts: tally.workouts,
      xml_errors: tally.xmlErrors,
    };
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
    return call(
      ingest,
      { provider: PROVIDER, records: batch },
      { timeout: "2 minutes" }
    ).pipe(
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
                cause: error._tag === "CallFailed" ? error.code : error._tag,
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
    source: Source,
    options: ReadOptions,
    saved: Effect.Effect<void, never, R>
  ) {
    const pending: HealthRecord[] = [];
    const reader = new ExportReader(options, (record) => {
      pending.push(record);
    });
    this.tally = reader.tally;
    const drain = (all: boolean) =>
      Effect.whileLoop({
        body: () =>
          this.send(
            pending.splice(0, options.batchSize),
            options.retryBase
          ).pipe(Effect.andThen(saved)),
        step: constVoid,
        while: () =>
          pending.length >= options.batchSize || (all && pending.length > 0),
      });
    return source.bytes.pipe(
      Stream.mapError(
        (failure) =>
          new RunFailed({ cause: "ReadFailed", reason: failure.reason })
      ),
      Stream.runForEach((chunk) =>
        Effect.try({
          catch: unreadable,
          try: () => {
            this.bytesRead += chunk.byteLength;
            reader.push(chunk);
          },
        }).pipe(Effect.andThen(drain(false)))
      ),
      Effect.andThen(
        Effect.try({
          catch: unreadable,
          try: () => {
            reader.end();
          },
        })
      ),
      Effect.andThen(drain(true))
    );
  }
}
