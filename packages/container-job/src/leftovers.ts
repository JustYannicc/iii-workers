// What a worker that died may have left: a container created but never started, whose --timeout
// never began and whose --rm never fires, and which, if it is a job's tools' container, holds the
// guard's volume past the guard. So each job is noted in the data folder before its first
// `podman run`, the note dropped once its containers are removed, and every note a worker
// finds when it starts is answered with the same removals. Only `rm` is relied on: what stands
// between the worker and the container program may not allow listing containers.
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { Deferred, Effect } from "effect";

import { guardName } from "./argv.ts";

/** A job's name as the worker makes it, and nothing else the folder may hold. */
const JOB = /^[0-9a-f-]{12}$/u;

// Older notes have no suffix and always require both removals, even after a change of guard.
const TOOLS_ONLY = ".tools";
interface Containers {
  readonly name: string;
  readonly toolsOnly: boolean;
}

const filename = ({ name, toolsOnly }: Containers) =>
  toolsOnly ? name + TOOLS_ONLY : name;

interface Leftovers {
  /** Note a job before its first container; fails when the folder cannot be written. */
  readonly note: (job: Containers) => Effect.Effect<void, string>;
  /** Drop a job's note once its containers are gone; a note that stays is swept later. */
  readonly drop: (job: Containers) => Effect.Effect<void>;
  /** The jobs noted and not dropped. */
  readonly left: Effect.Effect<readonly Containers[]>;
}

/** The notes of jobs, in `containers/` under the worker's data folder. */
const leftoversIn = (dataDir: string, worker: string): Leftovers => {
  const folder = path.join(dataDir, "containers");
  return {
    drop: (job) =>
      Effect.tryPromise(async () => {
        await rm(path.join(folder, filename(job)), { force: true });
      }).pipe(Effect.ignore),
    left: Effect.tryPromise(async () => await readdir(folder)).pipe(
      Effect.map((names) =>
        names.flatMap((file) => {
          const toolsOnly = file.endsWith(TOOLS_ONLY);
          const name = toolsOnly ? file.slice(0, -TOOLS_ONLY.length) : file;
          return name.startsWith(`${worker}-`) &&
            JOB.test(name.slice(worker.length + 1))
            ? [{ name, toolsOnly }]
            : [];
        })
      ),
      // No folder yet: no job was ever noted here.
      Effect.orElseSucceed((): readonly Containers[] => [])
    ),
    note: (job) =>
      Effect.tryPromise(async () => {
        await mkdir(folder, { recursive: true });
        await writeFile(path.join(folder, filename(job)), "");
      }).pipe(
        Effect.mapError(
          () =>
            `the ${worker} worker cannot note its job's containers in ${folder} (${worker.toUpperCase()}_DATA_DIR)`
        )
      ),
  };
};

/** Record the containers to remove before the job starts, even if it is interrupted during run. */
export const cleanupIn = (
  dataDir: string,
  worker: string,
  remove: (name: string) => Effect.Effect<boolean>
) =>
  Effect.gen(function* cleanup() {
    const notes = leftoversIn(dataDir, worker);
    const removeJob = (job: Containers) =>
      Effect.gen(function* removeContainers() {
        // The tools hold the guard's volume until they go. Try both even if one fails.
        const toolsGone = yield* remove(job.name);
        const guardGone = job.toolsOnly || (yield* remove(guardName(job.name)));
        if (toolsGone && guardGone) {
          yield* notes.drop(job);
        }
        return toolsGone && guardGone;
      });
    // Read before any live job can leave a note. Only removal runs alongside new jobs.
    const left = yield* notes.left;
    const swept = yield* Deferred.make<undefined>();
    yield* Effect.forkScoped(
      Effect.gen(function* sweep() {
        for (const job of left) {
          if (!(yield* removeJob(job))) {
            yield* Effect.logWarning(
              `${worker}: what job ${job.name} left could not be removed; it is tried again at the next start`
            );
          }
        }
        yield* Deferred.succeed(swept, undefined);
      })
    );
    return {
      swept: Deferred.await(swept),
      track: (job: Containers) =>
        notes
          .note(job)
          .pipe(Effect.andThen(Effect.addFinalizer(() => removeJob(job)))),
    };
  });
