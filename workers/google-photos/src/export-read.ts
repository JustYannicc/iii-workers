// Reading inside a Takeout archive in Drive: the archive is read in byte ranges through
// google-drive, so a part of any size is listed a page at a time, and one file is copied into
// storage without the rest being downloaded. The zip format is takeout-zip.ts; the copy,
// takeout-store.ts. Paths and names stay off the wide event; counts and sizes go on it.
import { ServiceRefused } from "connect/service";
import { Effect, Option } from "effect";
import {
  downloadFile,
  NotDownloadable,
  WholeOnly,
} from "google-drive/contracts";
import { CallFailed, call, EvlogLogger, implement } from "iii-effect";

import { readExport } from "./export-contracts.ts";
import { driveFailure } from "./exports.ts";
import { settings } from "./settings.ts";
import {
  contentTypeOf,
  folderOf,
  storableAs,
  typeOf,
} from "./takeout-entries.ts";
import { copyEntry } from "./takeout-store.ts";
import { dataOf, directoryOf, entriesAt, entryAt } from "./takeout-zip.ts";
import type { Entry, Ranges } from "./takeout-zip.ts";
import { UnreadableArchive } from "./unreadable-archive.ts";

const MEGABYTE = 1024 * 1024;
const CURSOR = /^c1\.(?<at>\d{1,16})$/u;

const unreadable = (reason: string) => new UnreadableArchive({ reason });

/** Bytes of the archive through google-drive, each part checked to be the one asked for. */
const partOf = (
  account: string | undefined,
  id: string,
  offset: number,
  length: number
) =>
  call(
    downloadFile,
    account === undefined
      ? { id, range: { length, offset } }
      : { account, id, range: { length, offset } }
  ).pipe(
    Effect.catchIf(
      (failure) => failure instanceof CallFailed,
      (failure) => Effect.fail(driveFailure(failure))
    ),
    Effect.catchIf(
      (failure) =>
        failure instanceof NotDownloadable || failure instanceof WholeOnly,
      () => Effect.fail(unreadable("it is not a file stored in Drive"))
    )
  );

/** The archive as ranges: its size from the first part, then any span of it. */
const rangesOf = (account: string | undefined, id: string) =>
  Effect.gen(function* ranges() {
    // A google-drive from before ranges drops `range` and answers the whole file: with no part
    // when it is small, too large for connect otherwise, which 4 bytes never are.
    const noRanges = new ServiceRefused({
      reason:
        "google-drive serves a version of google-drive::files::download that reads no byte range",
      service: "google-drive",
      status: 400,
    });
    const first = yield* partOf(account, id, 0, 4).pipe(
      Effect.catchTag("AnswerTooLarge", () => Effect.fail(noRanges))
    );
    if (first.part === undefined) {
      return yield* noRanges;
    }
    const size = first.part.total;
    const read = (offset: number, length: number) =>
      partOf(account, id, offset, length).pipe(
        Effect.flatMap((part) => {
          const bytes = Buffer.from(part.base64, "base64");
          return bytes.length === Math.min(length, size - offset)
            ? Effect.succeed(new Uint8Array(bytes))
            : Effect.fail(unreadable("google-drive answered a short part"));
        })
      );
    const archive: Ranges<
      Effect.Error<ReturnType<typeof partOf>>,
      Effect.Services<ReturnType<typeof partOf>>
    > = {
      read,
      size,
    };
    return archive;
  });

const described = (entry: Entry) => ({
  folder: folderOf(entry.path),
  bytes: entry.size,
  path: entry.path,
  taken_at: null,
  type: typeOf(entry.path),
});

export const readExportLive = implement(readExport, (input) =>
  Effect.gen(function* read() {
    const log = yield* EvlogLogger;
    const archive = yield* rangesOf(input.account, input.archive_id);
    const directory = yield* directoryOf(archive);
    if (input.path === undefined) {
      const at =
        input.cursor === undefined
          ? undefined
          : CURSOR.exec(input.cursor)?.groups?.at;
      if (input.cursor !== undefined && at === undefined) {
        return yield* unreadable("the cursor is not one this function gave");
      }
      const page = yield* entriesAt(
        archive,
        directory,
        at === undefined ? directory.start : Number(at),
        input.limit ?? 100
      );
      log.set({
        "google-photos": {
          archive_bytes: archive.size,
          entries: page.entries.length,
        },
      });
      return {
        entries: page.entries.map(described),
        file: null,
        next_cursor: page.next === null ? null : `c1.${page.next}`,
      };
    }
    const found = yield* entryAt(archive, directory, input.path);
    if (Option.isNone(found)) {
      return yield* unreadable("it holds no file at that path");
    }
    const entry = found.value;
    const { exportBucket, exportEntryMaxMegabytes } = yield* settings.get;
    if (entry.encrypted || (entry.method !== 0 && entry.method !== 8)) {
      return yield* unreadable(
        "that file is encrypted or packed in a way not read here"
      );
    }
    if (entry.size > exportEntryMaxMegabytes * MEGABYTE) {
      return yield* unreadable(
        `that file is ${Math.ceil(entry.size / MEGABYTE)} MB; files up to ${exportEntryMaxMegabytes} MB are copied (setting exportEntryMaxMegabytes)`
      );
    }
    if (!storableAs(entry.path)) {
      return yield* unreadable(
        "that file's path cannot name a file in storage"
      );
    }
    const start = yield* dataOf(archive, entry);
    const file = yield* copyEntry(archive, entry, start, {
      bucket: exportBucket,
      contentType: contentTypeOf(entry.path),
      key: `takeout/${input.archive_id}/${entry.path}`,
    });
    log.set({ "google-photos": { copied_bytes: file.bytes } });
    return {
      entries: [described(entry)],
      file: { bucket: file.bucket, key: file.key },
      next_cursor: null,
    };
  })
);
