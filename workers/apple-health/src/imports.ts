// Imports as a service: one at a time, run in a fiber the worker owns (so it outlives the call
// that started it and ends with the worker), its progress in memory while it runs and in iii's
// state worker (scope `apple-health`) after each batch, so it survives a restart as a record. An
// import a restart cut short reads as failed; running it again is safe, since keys are stable.
import { randomUUID } from "node:crypto";

import {
  Context,
  Duration,
  Effect,
  FiberSet,
  Layer,
  Option,
  Schema,
} from "effect";
import { call, defineSession } from "iii-effect";
import type { CallFailed, IIIWorker } from "iii-effect";
import { stateGet, stateList, stateSet } from "iii-effect/state";

import { isZone } from "./apple.ts";
import {
  ImportRefused,
  ImportRunning,
  NoSuchImport,
  Progress,
} from "./contracts.ts";
import { Run } from "./run.ts";
import type { ReadOptions } from "./run.ts";
import { settings } from "./settings.ts";
import { openObject, openPath } from "./source.ts";
import type { Source } from "./source.ts";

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
  readonly object?: { readonly bucket: string; readonly key: string };
  readonly path?: string;
}

/** A started import, with what its wide event may say about it. */
export interface Started {
  readonly id: string;
  readonly file: string;
  readonly from: Source["from"];
  readonly size: number | undefined;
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
    ) => Effect.Effect<Progress, NoSuchImport | CallFailed, IIIWorker>;
    readonly list: Effect.Effect<readonly Progress[], CallFailed, IIIWorker>;
  }
>()("apple-health/Imports") {}

const decodeProgress = Schema.decodeUnknownOption(Progress);

/** A stored import that says running but is not this process's: a restart cut it short. */
const settled = (progress: Progress, busy: string | undefined): Progress =>
  progress.status === "running" && busy !== progress.import
    ? { ...progress, reason: INTERRUPTED, status: "failed" }
    : progress;

/** Store a run's progress; a failed store is not the import's failure. */
const save = (run: Run) =>
  call(stateSet, {
    key: run.id,
    scope: SCOPE,
    value: run.snapshot(),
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

      const stored = Effect.gen(function* readStored() {
        const values = yield* call(stateList, { scope: SCOPE });
        return values.flatMap((value) => Option.toArray(decodeProgress(value)));
      });

      // Anything a predecessor left running was cut short: say so in the store too.
      yield* Effect.forkScoped(
        stored.pipe(
          Effect.flatMap((all) =>
            Effect.forEach(
              all.filter((progress) => progress.status === "running"),
              (progress) =>
                call(stateSet, {
                  key: progress.import,
                  scope: SCOPE,
                  value: settled(progress, undefined),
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
            import: { file: run.file, from: run.from, id: run.id },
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
              let failure: string | undefined;
              if (exit._tag === "Success") {
                run.status = "done";
              } else {
                run.status = "failed";
                const error = exit.cause.reasons.find(
                  (reason) => reason._tag === "Fail"
                );
                run.reason =
                  error?._tag === "Fail" ? error.error.reason : INTERRUPTED;
                failure =
                  error?._tag === "Fail" ? error.error.cause : "Interrupted";
              }
              busy = undefined;
              yield* save(run);
              yield* importSession.close(run.id, {
                import: {
                  ...run.summary(),
                  ...(failure === undefined ? {} : { failure }),
                },
              });
            })
          )
        );
      };

      const start = (request: ImportRequest) =>
        Effect.gen(function* starting() {
          if (busy !== undefined) {
            return yield* new ImportRunning({ import: busy });
          }
          if ((request.object === undefined) === (request.path === undefined)) {
            return yield* new ImportRefused({
              reason:
                "Give either object (a bucket and key in iii's storage worker) or path, not both.",
            });
          }
          const config = yield* settings.get;
          if (config.time_zone !== "" && !isZone(config.time_zone)) {
            return yield* new ImportRefused({
              reason:
                "The time_zone setting is not an IANA time zone, such as Europe/Zurich.",
            });
          }
          const id = randomUUID();
          // Held while the source opens, so a second call meanwhile is refused; let go on any
          // way the open ends but success (a failure, a defect, an interrupt), else the job owns it.
          busy = id;
          const source = yield* (
            request.object === undefined
              ? openPath(request.path ?? "")
              : openObject(request.object.bucket, request.object.key)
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
          runFork(
            job(run, source, {
              batchSize: config.batch_size,
              retryBase: options.retryBase ?? "1 second",
              skipTypes: new Set(config.skip_types),
              sleepGapMinutes: config.sleep_gap_minutes,
              timeZone: config.time_zone === "" ? undefined : config.time_zone,
            })
          );
          return {
            file: source.file,
            from: source.from,
            id,
            size: source.size,
          };
        });

      const get = (id: string) =>
        Effect.gen(function* getting() {
          const run = runs.get(id);
          if (run !== undefined) {
            return run.snapshot();
          }
          const value = yield* call(stateGet, { key: id, scope: SCOPE });
          const progress = decodeProgress(value);
          if (Option.isNone(progress)) {
            return yield* new NoSuchImport({ import: id });
          }
          return settled(progress.value, busy);
        });

      const list = Effect.gen(function* listing() {
        const all = (yield* stored)
          .filter((progress) => !runs.has(progress.import))
          .map((progress) => settled(progress, busy));
        const live = [...runs.values()].map((run) => run.snapshot());
        return [...live, ...all].toSorted((a, b) =>
          b.started.localeCompare(a.started)
        );
      });

      return { get, list, start };
    })
  );
