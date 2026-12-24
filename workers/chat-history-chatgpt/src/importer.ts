// Importing: the export comes down from storage to a temporary file, is read one conversations
// file at a time, and goes to chat-history's index in batches (chat-history::ingest::*) as each
// file is read. The export just read always stays: OpenAI does not document its form, so what this
// worker missed can be read again once it knows better. Exports uploaded before it are deleted once
// it was read whole and took nothing good away (setting deleteAfterImport), and forget-exports
// deletes every export the bucket holds. Wide events carry the export's name and counts, never a
// title or a message.
import {
  ImportFailed,
  ingestAdd,
  ingestBegin,
  ingestFinish,
  OlderExport,
} from "chat-history/contracts";
import type {
  ImportGone,
  NotKept,
  SourceDescription,
} from "chat-history/contracts";
import { Effect, Stream } from "effect";
import { call, EvlogLogger, implement } from "iii-effect";
import type { CallFailed } from "iii-effect/contract";

import {
  describe,
  forgetExports,
  importExport,
  onExportUploaded,
} from "./contracts.ts";
import { isPart, readExport, UnreadableError } from "./exports.ts";
import type { Part } from "./exports.ts";
import { settings } from "./settings.ts";
import {
  deleteObject,
  download,
  exportsIn,
  isDated,
  isExport,
} from "./storage.ts";
import type { Stored } from "./storage.ts";

const SOURCE = "chatgpt";

const failed = (file: string | null, reason: string) =>
  new ImportFailed({ file, reason, source: SOURCE });

/** chat-history failing mid-import is this import failing, in words. */
const layerFailed = (file: string) => (failure: CallFailed | ImportGone) =>
  failed(
    file,
    failure._tag === "ImportGone"
      ? "it was not finished: a later upload took its place, or chat-history restarted; upload it again"
      : `chat-history did not answer (${failure.code})`
  );

const storageFailed = (file: string | null) => (failure: CallFailed) =>
  failed(file, `the storage worker did not answer (${failure.code})`);

/**
 * Deletes the exports uploaded before one that was read whole; how many. That one has to be in the
 * bucket still, so the newest always stays, and one whose date says nothing is never older or newer
 * than another. A delete that fails is said, never the import's.
 */
const deleteOlder = (bucket: string, prefix: string, read: Stored) =>
  Effect.gen(function* deletingOlder() {
    const there = yield* exportsIn(bucket, prefix);
    if (!isDated(read) || !there.some(({ key }) => key === read.key)) {
      return 0;
    }
    const older = there.filter(
      (each) => isDated(each) && each.modified < read.modified
    );
    for (const { key } of older) {
      yield* call(deleteObject, { bucket, key });
    }
    return older.length;
  }).pipe(
    Effect.catch(({ code }) =>
      Effect.logWarning(
        `the exports before the one imported were not all deleted: storage did not answer (${code})`
      ).pipe(Effect.as(0))
    )
  );

export const describeLive = implement(describe, () =>
  Effect.gen(function* describeSource() {
    const value = yield* settings.get;
    const waiting = yield* exportsIn(value.bucket, value.prefix).pipe(
      Effect.map((found) =>
        found.map((item) => item.key.slice(value.prefix.length))
      ),
      Effect.orElseSucceed(() => [])
    );
    const description: SourceDescription = {
      name: "ChatGPT",
      route: "export",
      waiting,
    };
    return description;
  })
);

export const importLive = implement(
  importExport,
  ({ file, keepMissing, notBefore }) =>
    Effect.scoped(
      Effect.gen(function* importChats() {
        const log = yield* EvlogLogger;
        const value = yield* settings.get;
        const found = yield* exportsIn(value.bucket, value.prefix).pipe(
          Effect.mapError(storageFailed(file ?? null))
        );
        const chosen =
          file === undefined
            ? found[0]
            : found.find(
                (item) =>
                  item.key === `${value.prefix}${file}` || item.key === file
              );
        if (chosen === undefined) {
          return yield* failed(
            file ?? null,
            file === undefined
              ? `the bucket ${value.bucket} holds no export under ${value.prefix}: upload ChatGPT's export zip there`
              : "the bucket has no such export"
          );
        }
        const name = chosen.key.slice(value.prefix.length);
        log.set({ import: { file: name } });
        if (notBefore !== undefined && chosen.modified < notBefore) {
          return yield* new OlderExport({ file: name, source: SOURCE });
        }
        const local = yield* download(value.bucket, chosen.key).pipe(
          Effect.mapError((failure) => failed(name, failure.message))
        );
        // The import opens with the first file read, so an export that cannot be read at all
        // never opens one; each file goes to the index as soon as it is read, then is dropped.
        let importId: string | null = null;
        let conversations = 0;
        let skipped = 0;
        let notKept: NotKept = { files: 0, otherVersions: 0, toolTexts: 0 };
        const handOver = (part: Part) =>
          Effect.gen(function* oneFile() {
            if (importId === null) {
              const opened = yield* call(ingestBegin, {
                file: name,
                source: SOURCE,
                // 0 when storage gave no date this worker can read.
                uploadedAt: chosen.modified === 0 ? null : chosen.modified,
              }).pipe(
                // A newer export went in, or is going in, since this one was chosen.
                Effect.mapError((failure) =>
                  failure._tag === "OlderExport"
                    ? failure
                    : layerFailed(name)(failure)
                )
              );
              ({ importId } = opened);
            }
            const id = importId;
            conversations += part.conversations.length;
            skipped += part.skipped;
            notKept = {
              files: notKept.files + part.files,
              otherVersions: notKept.otherVersions + part.otherVersions,
              toolTexts: notKept.toolTexts + part.toolTexts,
            };
            for (
              let at = 0;
              at < part.conversations.length;
              at += value.batchSize
            ) {
              yield* call(ingestAdd, {
                conversations: part.conversations.slice(
                  at,
                  at + value.batchSize
                ),
                importId: id,
              }).pipe(Effect.mapError(layerFailed(name)));
            }
          });
        const read = yield* Stream.fromAsyncIterable(
          readExport(local, chosen.key),
          (error) =>
            // An error of our own says what is wrong in words; any other may quote a host path.
            failed(
              name,
              error instanceof UnreadableError
                ? error.message
                : "it cannot be read"
            )
        ).pipe(Stream.runForEach(handOver), Effect.result);
        if (read._tag === "Failure") {
          // A later file failed after earlier ones went in: close the import with what came in,
          // removing nothing, so it is recorded and announced with the file it could not read, then
          // say what failed.
          if (importId !== null) {
            yield* call(ingestFinish, {
              importId,
              keepMissing: true,
              notKept,
              skipped: skipped + 1,
            }).pipe(Effect.ignore);
          }
          return yield* read.failure;
        }
        if (importId === null || conversations === 0) {
          // Not finished, so nothing is removed: an open import lapses or a newer one replaces it.
          return yield* failed(name, "it holds no conversations");
        }
        // Removing what an export lacks is only safe when it is whole: not one part of a split
        // export, and not one of which this worker could not read everything.
        const whole = skipped === 0 && !isPart(chosen.key);
        const result = yield* call(ingestFinish, {
          importId,
          keepMissing: keepMissing === true || !whole,
          notKept,
          skipped,
        }).pipe(Effect.mapError(layerFailed(name)));
        // An export that was not read whole, or that would have taken something good out of the
        // index, does not stand in for the ones before it: they stay.
        const { kept, notRemoved } = result.conversations;
        const deleted =
          value.deleteAfterImport && whole && kept === 0 && notRemoved === 0
            ? yield* deleteOlder(value.bucket, value.prefix, chosen)
            : 0;
        log.set({
          import: { ...result.conversations, deleted, notKept, skipped },
        });
        return result;
      })
    )
);

export const forgetExportsLive = implement(forgetExports, () =>
  Effect.gen(function* forgetAll() {
    const log = yield* EvlogLogger;
    const value = yield* settings.get;
    const found = yield* exportsIn(value.bucket, value.prefix).pipe(
      Effect.mapError(storageFailed(null))
    );
    for (const item of found) {
      yield* call(deleteObject, { bucket: value.bucket, key: item.key }).pipe(
        Effect.mapError(storageFailed(null))
      );
    }
    log.set({ forget: { deleted: found.length } });
    return { deleted: found.length };
  })
);

export const onExportUploadedLive = implement(
  onExportUploaded,
  ({ bucket, key }) =>
    Effect.gen(function* uploaded() {
      const log = yield* EvlogLogger;
      const value = yield* settings.get;
      const ours =
        value.importOnUpload &&
        bucket === value.bucket &&
        key.startsWith(value.prefix) &&
        isExport(key);
      log.set({ upload: { ours } });
      if (!ours) {
        return { imported: false };
      }
      // Its failure is on this invocation's wide event; the upload itself is not the caller's.
      const done = yield* call(
        importExport,
        { file: key.slice(value.prefix.length) },
        // A whole account's export takes minutes to read and hand over.
        { timeout: "30 minutes" }
      ).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false)
      );
      return { imported: done };
    })
);
