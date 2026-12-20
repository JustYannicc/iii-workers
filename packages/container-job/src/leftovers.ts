// What a worker that died may have left: a container created but never started, whose --timeout
// never began and whose --rm never fires, and which, if it is a job's tools' container, holds the
// guard's volume past the guard. So each job is noted in the data folder before its first
// `podman run`, the note dropped once both its containers are removed, and every note a worker
// finds when it starts is answered with the same removals. Only `rm` is relied on: what stands
// between the worker and the container program may not allow listing containers.
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { Effect } from "effect";

/** A job's name as the worker makes it, and nothing else the folder may hold. */
const JOB = /^[0-9a-f-]{12}$/u;

export interface Leftovers {
  /** Note a job before its first container; fails when the folder cannot be written. */
  readonly note: (name: string) => Effect.Effect<void, string>;
  /** Drop a job's note once both its containers are gone; a note that stays is swept later. */
  readonly drop: (name: string) => Effect.Effect<void>;
  /** The jobs noted and not dropped. */
  readonly left: Effect.Effect<readonly string[]>;
}

/** The notes of jobs, in `containers/` under the worker's data folder. */
export const leftoversIn = (dataDir: string, worker: string): Leftovers => {
  const folder = path.join(dataDir, "containers");
  return {
    drop: (name) =>
      Effect.tryPromise(async () => {
        await rm(path.join(folder, name), { force: true });
      }).pipe(Effect.ignore),
    left: Effect.tryPromise(async () => await readdir(folder)).pipe(
      Effect.map((names) =>
        names.filter(
          (name) =>
            name.startsWith(`${worker}-`) &&
            JOB.test(name.slice(worker.length + 1))
        )
      ),
      // No folder yet: no job was ever noted here.
      Effect.orElseSucceed((): readonly string[] => [])
    ),
    note: (name) =>
      Effect.tryPromise(async () => {
        await mkdir(folder, { recursive: true });
        await writeFile(path.join(folder, name), "");
      }).pipe(
        Effect.mapError(
          () =>
            `the ${worker} worker cannot note its job's containers in ${folder} (${worker.toUpperCase()}_DATA_DIR)`
        )
      ),
  };
};
