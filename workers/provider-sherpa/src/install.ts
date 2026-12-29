// Installs: each model at most once at a time, in the worker's own scope, so a caller that stops
// waiting leaves it running and the next call for the same model joins it. Stages and the end are
// raised as provider::sherpa::on-model-progress. Jobs live in memory; after a restart the next
// install resumes the partial download from disk.
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { Context, Deferred, Effect, Layer, Option } from "effect";
import type { Duration } from "effect";
import { saidOnce } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import type { SherpaFailed } from "./contracts.ts";
import { discard } from "./download.ts";
import { Engine } from "./engine.ts";
import { failure, fetchedInto, onDisk, tell } from "./fetching.ts";
import type { Progress } from "./fetching.ts";
import { Router } from "./router.ts";
import { isInstalled, MARKER, markerText, Models } from "./store.ts";

interface Job {
  readonly progress: Progress;
  readonly done: Deferred.Deferred<Progress, SherpaFailed>;
}

export class Installs extends Context.Service<
  Installs,
  {
    /** The install of `model`, started now or joined; waits up to `wait` for its end. */
    readonly install: (
      model: string,
      wait: Duration.Duration
    ) => Effect.Effect<
      { readonly progress: Progress; readonly done: boolean },
      SherpaFailed
    >;
    /** Whether `model` is being installed now. */
    readonly running: (model: string) => boolean;
    /**
     * Run `remove` with `model` held: refused (`installing`) while it is installed, and no
     * install starts or answers "installed" for it until `remove` ends.
     */
    readonly removing: <A, E, R>(
      model: string,
      remove: Effect.Effect<A, E, R>
    ) => Effect.Effect<A, E | SherpaFailed, R>;
  }
>()("provider-sherpa/Installs") {}

const beingRemoved = (model: string) =>
  failure(
    "installing",
    `${model} is being removed; install it once that ends`,
    model
  );

export const installsLive = Layer.effect(
  Installs,
  Effect.gen(function* makeInstalls() {
    const scope = yield* Effect.scope;
    const models = yield* Models;
    const engine = yield* Engine;
    const router = yield* Router;
    const worker = yield* Effect.context<IIIWorker>();
    const jobs = new Map<string, Job>();
    const removals = new Set<string>();

    const fetchModel = fetchedInto(models.folder, (model, archive, into) =>
      engine.run("unpack", { archive, into }, model)
    );

    const work = (job: Job) =>
      Effect.gen(function* runInstall() {
        const { progress } = job;
        const entry = yield* models.entry(progress.model);
        const { folder } = models;
        const staging = path.join(folder, ".staging", entry.id);
        yield* onDisk(entry.id, "Making the download folder", async () => {
          await mkdir(path.join(folder, ".downloads"), { recursive: true });
        });
        yield* tell(progress);
        const target = path.join(folder, entry.id);
        yield* fetchModel(entry, progress, staging).pipe(
          Effect.tap(() =>
            onDisk(entry.id, "Clearing the model's old folder", async () => {
              await rm(target, { force: true, recursive: true });
            })
          ),
          Effect.flatMap((from) =>
            Effect.tryPromise({
              catch: () =>
                failure(
                  "unpack_failed",
                  "the download did not hold the model's folder",
                  entry.id
                ),
              try: async () => {
                await rename(from, target);
              },
            })
          ),
          Effect.andThen(
            onDisk(entry.id, "Marking the model installed", async () => {
              await writeFile(path.join(target, MARKER), markerText(entry));
            })
          ),
          // Best effort: what is left is cleared before the next unpack anyway.
          Effect.ensuring(
            Effect.promise(async () => {
              await rm(staging, { force: true, recursive: true }).catch(
                () => null
              );
            })
          )
        );
        // Best effort: the model is installed; a bundle left behind is only disk.
        yield* Effect.promise(async () => {
          await discard(
            path.join(folder, ".downloads", `${entry.id}.tar.bz2`)
          ).catch(() => null);
        });
        yield* models.forget(entry.id);
        // The model is installed whatever the router says; it hears again when it next starts.
        yield* router.sync.pipe(
          saidOnce("provider-sherpa telling llm-router of its models")
        );
        progress.stage = "installed";
        yield* tell(progress);
        return progress;
      });

    // Finding the job and recording a new one is one step: two callers share one install.
    const claim = (model: string, total: number) =>
      Effect.suspend(() => {
        if (removals.has(model)) {
          return Effect.fail(beingRemoved(model));
        }
        const found = jobs.get(model);
        if (found !== undefined) {
          return Effect.succeed({ fresh: false, job: found });
        }
        const job: Job = {
          done: Deferred.makeUnsafe<Progress, SherpaFailed>(),
          progress: {
            model,
            received_bytes: 0,
            stage: "downloading",
            total_bytes: total,
          },
        };
        jobs.set(model, job);
        return Effect.succeed({ fresh: true, job });
      });

    const start = (job: Job) =>
      Effect.gen(function* startInstall() {
        const { model } = job.progress;
        yield* work(job).pipe(
          Effect.scoped,
          Effect.tapError((error) =>
            Effect.gen(function* failed() {
              job.progress.stage = "failed";
              yield* tell(job.progress, error.message);
            })
          ),
          Effect.exit,
          Effect.flatMap((exit) => Deferred.done(job.done, exit)),
          Effect.ensuring(
            Effect.sync(() => {
              jobs.delete(model);
            })
          ),
          Effect.provide(worker),
          Effect.forkIn(scope)
        );
      });

    return {
      install: (model, wait) =>
        Effect.gen(function* installModel() {
          const entry = yield* models.entry(model);
          if (removals.has(entry.id)) {
            return yield* beingRemoved(entry.id);
          }
          if (isInstalled(models.folder, entry.id) && !jobs.has(entry.id)) {
            return {
              done: true,
              progress: {
                model: entry.id,
                received_bytes: entry.bytes,
                stage: "installed" as const,
                total_bytes: entry.bytes,
              },
            };
          }
          const { fresh, job } = yield* claim(entry.id, entry.bytes);
          if (fresh) {
            yield* start(job);
          }
          const ended = yield* Deferred.await(job.done).pipe(
            Effect.timeoutOption(wait)
          );
          return Option.isSome(ended)
            ? { done: true, progress: ended.value }
            : { done: false, progress: job.progress };
        }),
      removing: <A, E, R>(model: string, remove: Effect.Effect<A, E, R>) =>
        Effect.suspend((): Effect.Effect<A, E | SherpaFailed, R> => {
          if (jobs.has(model) || removals.has(model)) {
            return Effect.fail(
              failure(
                "installing",
                `${model} is being installed or removed; remove it once that ends`,
                model
              )
            );
          }
          removals.add(model);
          return remove.pipe(
            Effect.ensuring(
              Effect.sync(() => {
                removals.delete(model);
              })
            )
          );
        }),
      running: (model) => jobs.has(model),
    };
  })
);
