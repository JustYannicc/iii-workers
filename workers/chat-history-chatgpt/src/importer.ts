// Importing: the export comes down from storage to a temporary file, is read one conversations
// file at a time, and goes to chat-history's index in batches (chat-history::ingest::*) as each
// file is read. An import deletes no export: OpenAI does not document its form, so what this worker
// missed can be read again once it knows better. Only forget-exports deletes them, when the person
// asks. Wide events carry the export's name and counts, never a title or a message.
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
import { deleteObject } from "iii-effect-adapters/storage";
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
import { download, exportsIn, isExport } from "./storage.ts";
import type { Stored } from "./storage.ts";

const SOURCE = "chatgpt";

const failed = (file: string | null, reason: string) =>
  new ImportFailed({ file, reason, source: SOURCE });

/** chat-history failing mid-import is this import failing, in words. */
const layerFailed = (file: string) => (failure: CallFailed | ImportGone) =>
  failed(
    file,
    failure._tag === "ImportGone"
      ? "it was not finished: a later upload took its place, forget-all emptied the index, or chat-history restarted; upload it again"
      : `chat-history did not answer (${failure.code})`
  );

const storageFailed = (file: string | null) => (failure: CallFailed) =>
  failed(file, `${failure.functionId} did not answer (${failure.code})`);

/** Whether the bucket still holds that very upload, by the date storage gives it. */
const isStillThere = (bucket: string, prefix: string, upload: Stored) =>
  exportsIn(bucket, prefix).pipe(
    Effect.map((found) =>
      found.some(
        ({ dated, key, size }) =>
          key === upload.key && dated === upload.dated && size === upload.size
      )
    )
  );

export const describeLive = implement(describe, () =>
  Effect.gen(function* describeSource() {
    const value = yield* settings.get;
    const exports = yield* exportsIn(value.bucket, value.prefix).pipe(
      Effect.map((found) =>
        found.map(({ key, modified, size }) => ({
          name: key.slice(value.prefix.length),
          size,
          uploadedAt: modified === 0 ? null : new Date(modified).toISOString(),
        }))
      ),
      // Said as such: nobody may take it for a bucket that holds none.
      Effect.orElseSucceed(() => null)
    );
    const description: SourceDescription = {
      exports,
      name: "ChatGPT",
      route: "export",
    };
    return description;
  })
);

export const importLive = implement(
  importExport,
  ({ file, keepMissing, notBefore }) =>
    Effect.scoped(
      Effect.gen(function* importChats() {
        const startedAt = Date.now();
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
              // Looked at before it opens, so an export that is gone cuts no other import off.
              const isThere = yield* isStillThere(
                value.bucket,
                value.prefix,
                chosen
              ).pipe(Effect.mapError(storageFailed(name)));
              if (!isThere) {
                return yield* failed(
                  name,
                  "it was deleted, or uploaded again, while it was read"
                );
              }
              ({ importId } = yield* call(ingestBegin, {
                file: name,
                source: SOURCE,
                startedAt,
                // 0 when storage gave no date this worker can read.
                uploadedAt: chosen.modified === 0 ? null : chosen.modified,
              }).pipe(
                // A newer export went in, or is going in, since this one was chosen.
                Effect.mapError((failure) =>
                  failure._tag === "OlderExport"
                    ? failure
                    : layerFailed(name)(failure)
                )
              ));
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
        log.set({ import: { ...result.conversations, notKept, skipped } });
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
    // Listed once more, so that no name of a deleted one stays in iii's state.
    yield* exportsIn(value.bucket, value.prefix).pipe(
      Effect.mapError(storageFailed(null))
    );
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
      const isExportOfOurs =
        bucket === value.bucket &&
        key.startsWith(value.prefix) &&
        isExport(key);
      log.set({ upload: { ours: isExportOfOurs } });
      if (isExportOfOurs && !value.importOnUpload) {
        // Nobody reads it yet, but a date that lies ahead has to be noticed now.
        yield* exportsIn(value.bucket, value.prefix).pipe(Effect.ignore);
      }
      if (!isExportOfOurs || !value.importOnUpload) {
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
