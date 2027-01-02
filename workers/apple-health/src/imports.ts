// Imports as a service: one at a time, run in a fiber the worker owns (so it outlives the call
// that started it and ends with the worker, or with a cancel), its progress in memory while the
// worker runs, and its status and totals in iii's state worker (scope `apple-health`) after each
// batch, so it survives a restart as a record (stored.ts says what state holds). An import a
// restart cut short reads as failed; running it again is safe, since keys are stable.
//
// "One at a time" is held in this process's memory, which holds because iii runs one process per
// worker name and refuses a second (WORKER_NAMESPACE_CONFLICT, docs/effect-on-iii.md).
import { randomUUID } from "node:crypto";

import {
  Context,
  Duration,
  Effect,
  Fiber,
  FiberSet,
  Layer,
  Option,
} from "effect";
import { call, CurrentInvocation, defineSession, raise } from "iii-effect";
import type { CallFailed, IIIWorker } from "iii-effect";
import { stateGet, stateList, stateSet } from "iii-effect/state";

import {
  ImportNotRunning,
  ImportRefused,
  ImportRunning,
  NoSuchImport,
  onImportFinished,
} from "./contracts.ts";
import type { ImportProgress, listImports } from "./contracts.ts";
import { Run } from "./run.ts";
import type { ReadOptions } from "./run.ts";
import { settings } from "./settings.ts";
import { openObject } from "./source.ts";
import type { Source } from "./source.ts";
import { CANCELLED, decodeStored, fromStored, toStored } from "./stored.ts";
import { isZone } from "./zones.ts";

const SCOPE = "apple-health";
const INTERRUPTED =
  "The worker stopped while this import ran. Import the same export again: records keep their keys, so nothing is counted twice.";
/** How often a running import's progress is stored at most. */
const SAVE_EVERY = Duration.seconds(5);

/** One wide event per import, from start to end, with counts only. */
export const importSession = defineSession({ idle: "1 hour", name: "import" });

type Sessions = Effect.Services<ReturnType<typeof importSession.close>>;
type SettingsNeeds = Effect.Services<typeof settings.get>;

export interface ImportRequest {
  readonly bucket: string;
  readonly key: string;
}

/** A started import. */
export interface Started {
  readonly id: string;
  readonly keyHash: string;
  readonly size: number;
}

export class Imports extends Context.Service<
  Imports,
  {
    readonly start: (
      request: ImportRequest
    ) => Effect.Effect<
      Started,
      ImportRunning | ImportRefused | CallFailed,
      IIIWorker | SettingsNeeds
    >;
    readonly get: (
      id: string
    ) => Effect.Effect<ImportProgress, NoSuchImport | CallFailed, IIIWorker>;
    readonly list: Effect.Effect<
      typeof listImports.output.Type,
      CallFailed,
      IIIWorker
    >;
    readonly cancel: (
      id: string
    ) => Effect.Effect<
      ImportProgress,
      NoSuchImport | ImportNotRunning | CallFailed,
      IIIWorker
    >;
  }
>()("apple-health/Imports") {}

/** A stored import that says running but is not this process's: a restart cut it short. */
const settled = (
  progress: ImportProgress,
  busy: string | undefined
): ImportProgress =>
  progress.status === "running" && busy !== progress.import
    ? {
        ...progress,
        failure: "interrupted",
        reason: INTERRUPTED,
        status: "failed",
      }
    : progress;

/** Store what state holds of a run's progress; a failed store is not the import's failure. */
const save = (run: Run) =>
  call(stateSet, {
    key: run.id,
    scope: SCOPE,
    value: toStored(run.snapshot()),
  }).pipe(Effect.asVoid, Effect.ignore);

export interface ImportsOptions {
  /** The first wait before a batch is handed in again; doubles each time. */
  readonly retryBase?: Duration.Input;
}

export const importsLayer = (options: ImportsOptions = {}) =>
  Layer.effect(
    Imports,
    Effect.gen(function* makeImports() {
      const fibers = yield* FiberSet.make();
      const runFork = yield* FiberSet.runtime(fibers)<IIIWorker | Sessions>();
      const context = yield* Effect.context<IIIWorker>();
      /** The import being started or run, if any. */
      let busy: string | undefined;
      /** This process's imports, for their progress without a read of the store. */
      const runs = new Map<string, Run>();
      /** The running import's fiber, for a cancel. */
      const running = new Map<string, Fiber.Fiber<unknown, unknown>>();
      /** Imports asked to stop: they end cancelled, not interrupted. */
      const cancelling = new Set<string>();

      const stored = Effect.gen(function* readStored() {
        const values = yield* call(stateList, { scope: SCOPE });
        const imports = values.flatMap((value) =>
          Option.toArray(decodeStored(value)).map(fromStored)
        );
        return { imports, unreadable_imports: values.length - imports.length };
      });

      // Anything a predecessor left running was cut short: say so in the store too.
      yield* Effect.forkScoped(
        stored.pipe(
          Effect.flatMap(({ imports }) =>
            Effect.forEach(
              imports.filter((progress) => progress.status === "running"),
              (progress) =>
                call(stateSet, {
                  key: progress.import,
                  scope: SCOPE,
                  value: toStored(settled(progress, undefined)),
                }),
              { discard: true }
            )
          ),
          Effect.ignore,
          Effect.provideContext(context)
        )
      );

      const job = (run: Run, source: Source, read: ReadOptions) => {
        let lastSave = 0;
        const throttledSave = Effect.suspend(() => {
          const now = Date.now();
          if (now - lastSave < Duration.toMillis(SAVE_EVERY)) {
            return Effect.void;
          }
          lastSave = now;
          return Effect.andThen(
            save(run),
            importSession.set(run.id, { import: { status: "running" } })
          );
        });
        return Effect.gen(function* importing() {
          yield* importSession.set(run.id, {
            import: { id: run.id, key_hash: run.keyHash },
          });
          yield* save(run);
          yield* run.read(source, read, throttledSave);
        }).pipe(
          Effect.withSpan("apple-health import", {
            attributes: { import: run.id },
          }),
          Effect.onExit((exit) =>
            Effect.gen(function* finished() {
              run.finished = new Date().toISOString();
              running.delete(run.id);
              if (exit._tag === "Success") {
                run.status = "done";
              } else if (cancelling.delete(run.id)) {
                run.status = "cancelled";
                run.reason = CANCELLED;
              } else {
                run.status = "failed";
                const error = exit.cause.reasons.find(
                  (reason) => reason._tag === "Fail"
                );
                run.reason =
                  error?._tag === "Fail" ? error.error.reason : INTERRUPTED;
                run.failure =
                  error?._tag === "Fail" ? error.error.cause : "interrupted";
              }
              busy = undefined;
              yield* save(run);
              yield* importSession.close(run.id, { import: run.summary() });
              yield* raise(onImportFinished, {
                changed: run.changed,
                event_id: `apple-health:finished:${run.id}`,
                import: run.id,
                records_sent: run.recordsSent,
                refused: run.refused,
                status: run.status,
              }).pipe(
                Effect.catchTag("CallFailed", ({ code }) =>
                  Effect.logWarning(
                    `${onImportFinished.id} was not raised (${code})`
                  )
                )
              );
            })
          )
        );
      };

      const start = (request: ImportRequest) =>
        Effect.gen(function* starting() {
          if (busy !== undefined) {
            return yield* new ImportRunning({ import: busy });
          }
          const config = yield* settings.get;
          if (config.time_zone !== "" && !isZone(config.time_zone)) {
            return yield* new ImportRefused({
              reason:
                "The time_zone setting is not an IANA time zone, such as America/Chicago.",
            });
          }
          const id = randomUUID();
          // Held while the source opens, so a second call meanwhile is refused; let go on any
          // way the open ends but success (a failure, a defect, an interrupt), else the job owns it.
          busy = id;
          const retryBase = options.retryBase ?? "1 second";
          const source = yield* openObject(
            request.bucket,
            request.key,
            retryBase
          ).pipe(
            Effect.onExit((exit) =>
              Effect.sync(() => {
                if (exit._tag === "Failure") {
                  busy = undefined;
                }
              })
            )
          );
          const run = new Run(id, source);
          runs.set(id, run);
          // The job runs as part of the invocation that started it, so its calls name this worker
          // and that invocation as their caller: health::ingest takes the provider from it.
          const invocation = yield* CurrentInvocation;
          const fiber = runFork(
            job(run, source, {
              batchSize: config.batch_size,
              maxRecords: config.max_records,
              maxXmlBytes: config.max_xml_mib * 1024 * 1024,
              retryBase,
              skipTypes: new Set(config.skip_types),
              sleepGapMinutes: config.sleep_gap_minutes,
              timeZone: config.time_zone === "" ? undefined : config.time_zone,
            }).pipe(Effect.provideService(CurrentInvocation, invocation))
          );
          running.set(id, fiber);
          return { id, keyHash: source.keyHash, size: source.size };
        });

      const get = (id: string) =>
        Effect.gen(function* getting() {
          const run = runs.get(id);
          if (run !== undefined) {
            return run.snapshot();
          }
          const value = yield* call(stateGet, { key: id, scope: SCOPE });
          const kept = decodeStored(value);
          if (Option.isNone(kept)) {
            return yield* new NoSuchImport({ import: id });
          }
          return settled(fromStored(kept.value), busy);
        });

      const list = Effect.gen(function* listing() {
        const { imports, unreadable_imports } = yield* stored;
        const all = imports
          .filter((progress) => !runs.has(progress.import))
          .map((progress) => settled(progress, busy));
        const live = [...runs.values()].map((run) => run.snapshot());
        return {
          imports: [...live, ...all].toSorted((a, b) =>
            b.started.localeCompare(a.started)
          ),
          unreadable_imports,
        };
      });

      const cancel = (id: string) =>
        Effect.gen(function* stopping() {
          const fiber = running.get(id);
          const run = runs.get(id);
          if (fiber === undefined || run === undefined) {
            const progress = yield* get(id);
            return yield* new ImportNotRunning({
              import: id,
              status: progress.status,
            });
          }
          cancelling.add(id);
          // Waits for the import to stop and its record to say cancelled.
          yield* Fiber.interrupt(fiber);
          return run.snapshot();
        });

      return { cancel, get, list, start };
    })
  );
