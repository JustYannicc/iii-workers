// A model's folder, whole and checked, before it goes into place: from the release's bundle, or
// file by file for a model whose catalog entry names its files.
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";

import { Duration, Effect, Fiber, Schedule } from "effect";
import { isObserved, raise, saidOnce } from "iii-effect";

import { modelProgress, SherpaFailed } from "./contracts.ts";
import type { Stage } from "./contracts.ts";
import { discard, download } from "./download.ts";
import type { CatalogEntry, ModelFile } from "./families.ts";

export interface Progress {
  readonly model: string;
  stage: Stage;
  received_bytes: number;
  readonly total_bytes: number;
}

export const failure = (
  reason: SherpaFailed["reason"],
  message: string,
  model: string
) => new SherpaFailed({ message, model, reason });

/** A step in the model folder; one that fails says so, typed, as `disk_failed`. */
export const onDisk = (model: string, step: string, run: () => Promise<void>) =>
  Effect.tryPromise({
    catch: () =>
      failure(
        "disk_failed",
        `${step} failed in the model folder; check that SHERPA_MODELS_DIR is writable and has room`,
        model
      ),
    try: run,
  });

/** Tell whoever observes provider::sherpa::on-model-progress how an install stands. */
export const tell = (progress: Progress, message: string | null = null) =>
  Effect.gen(function* tellObservers() {
    if (yield* isObserved(modelProgress)) {
      yield* raise(modelProgress, { ...progress, message });
    }
  }).pipe(
    saidOnce("provider-sherpa telling observers of an install"),
    Effect.asVoid
  );

/** `downloads`, with observers told how far they are every few seconds. */
const telling = <A, E>(progress: Progress, downloads: Effect.Effect<A, E>) =>
  Effect.gen(function* tellWhileFetching() {
    const ticker = yield* tell(progress).pipe(
      Effect.repeat(Schedule.spaced(Duration.seconds(3))),
      Effect.forkScoped
    );
    return yield* downloads.pipe(Effect.ensuring(Fiber.interrupt(ticker)));
  });

/** One file to disk, `before` bytes of the model being there already. */
const fetched = (
  progress: Progress,
  before: number,
  file: { into: string; total: number; url: string }
) =>
  Effect.tryPromise({
    catch: (cause) =>
      failure(
        "download_failed",
        `the download stopped (${cause instanceof Error ? cause.message : "unknown"}); install again to resume it`,
        progress.model
      ),
    try: async (signal) =>
      await download({
        ...file,
        progress: (received) => {
          progress.received_bytes = before + received;
        },
        signal,
      }),
  });

/** Refuse a download whose sum is another one, and delete it. */
const checked = (
  model: string,
  into: string,
  sums: { readonly got: string; readonly pinned: string }
) =>
  Effect.gen(function* checkSum() {
    if (sums.got === sums.pinned) {
      return;
    }
    yield* onDisk(model, "Deleting the bad download", async () => {
      await discard(into);
    });
    return yield* failure(
      "checksum_mismatch",
      `the SHA-256 of ${path.basename(into)} is not the pinned one (${sums.pinned}); it was deleted, install again`,
      model
    );
  });

/** Unpacks a checked bundle into a folder: the speech process does it. */
type Unpack = (
  model: string,
  archive: string,
  into: string
) => Effect.Effect<unknown, SherpaFailed>;

/**
 * Fetches a model into `folder`'s downloads and answers where its checked folder is: in
 * `staging`, or where its files were gathered. The caller moves it into place.
 */
export const fetchedInto = (folder: string, unpack: Unpack) => {
  /** The release's bundle, checked and unpacked: the model's folder in `staging`. */
  const unpacked = (entry: CatalogEntry, progress: Progress, staging: string) =>
    Effect.gen(function* fetchBundle() {
      const archive = path.join(folder, ".downloads", `${entry.id}.tar.bz2`);
      const bundle = yield* telling(
        progress,
        fetched(progress, 0, {
          into: archive,
          total: entry.bytes,
          url: entry.url,
        })
      );
      progress.stage = "verifying";
      yield* tell(progress);
      yield* checked(entry.id, archive, {
        got: bundle.sha256,
        pinned: entry.sha256,
      });
      progress.stage = "unpacking";
      yield* tell(progress);
      yield* onDisk(entry.id, "Clearing the staging folder", async () => {
        await rm(staging, { force: true, recursive: true });
      });
      // A failed unpack leaves the checked bundle for the next try, and no half-unpacked folder.
      yield* unpack(entry.id, archive, staging);
      return path.join(staging, entry.id);
    });

  /**
   * The model's files, one after the other and each checked as it comes, for a model whose
   * bundle the release replaces under the same name: the folder they are in.
   */
  const gathered = (
    entry: CatalogEntry,
    files: readonly ModelFile[],
    progress: Progress
  ) =>
    Effect.gen(function* fetchFiles() {
      const waiting = path.join(folder, ".downloads", entry.id);
      let before = 0;
      const all = Effect.forEach(
        files,
        (file) =>
          Effect.gen(function* fetchFile() {
            const into = path.join(waiting, file.path);
            yield* onDisk(entry.id, "Making the download folder", async () => {
              await mkdir(path.dirname(into), { recursive: true });
            });
            const { sha256 } = yield* fetched(progress, before, {
              into,
              total: file.bytes,
              url: `${entry.url}/${file.path}`,
            });
            yield* checked(entry.id, into, {
              got: sha256,
              pinned: file.sha256,
            });
            before += file.bytes;
          }),
        { discard: true }
      );
      yield* telling(progress, all);
      progress.stage = "verifying";
      yield* tell(progress);
      return waiting;
    });

  return (entry: CatalogEntry, progress: Progress, staging: string) =>
    entry.files === undefined
      ? unpacked(entry, progress, staging)
      : gathered(entry, entry.files, progress);
};
