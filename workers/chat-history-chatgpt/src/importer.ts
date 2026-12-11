// Importing: the export comes down from storage to a temporary file, is read one conversations
// file at a time, and goes to chat-history's index in batches (chat-history::ingest::*) as each
// file is read. Once imported it is deleted from the bucket (setting deleteAfterImport), and
// forget-exports deletes every export the bucket holds. Wide events carry the export's name and
// counts, never a title or a message.
import {
  ACCOUNT_ACTIONS,
  CONVERSATION_ACTIONS,
  ImportFailed,
  ingestAdd,
  ingestBegin,
  ingestFinish,
} from "chat-history/contracts";
import type { ImportGone, SourceDescription } from "chat-history/contracts";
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
import type { Parsed } from "./parse.ts";
import { settings } from "./settings.ts";
import { deleteObject, download, exportsIn, isExport } from "./storage.ts";

const SOURCE = "chatgpt";

/** Why this source does nothing beyond reading: the same answer for every action. */
const EXPORT_ONLY =
  "it reads ChatGPT's data export, which cannot change anything in ChatGPT";

/**
 * The route that could: acting in the person's own signed-in session on chatgpt.com, through the
 * signed-in web sessions worker. ChatGPT's terms of use forbid extracting data programmatically,
 * so whether that source is built is the account holder's choice.
 */
const LIVE_ROUTE =
  "a live ChatGPT source acting in the person's own signed-in session, through the signed-in web sessions route; OpenAI's terms of use forbid programmatic access, so building it is the account holder's choice";

const failed = (file: string | null, reason: string) =>
  new ImportFailed({ file, reason, source: SOURCE });

/** chat-history failing mid-import is this import failing, in words. */
const layerFailed = (file: string) => (failure: CallFailed | ImportGone) =>
  failed(
    file,
    failure._tag === "ImportGone"
      ? "chat-history restarted during the import; import again"
      : `chat-history did not answer (${failure.code})`
  );

const storageFailed = (file: string | null) => (failure: CallFailed) =>
  failed(file, `the storage worker did not answer (${failure.code})`);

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
      // Everything a person does in ChatGPT itself needs the live route; none is impossible.
      actions: [...CONVERSATION_ACTIONS, ...ACCOUNT_ACTIONS].map((action) => ({
        action,
        route: LIVE_ROUTE,
        state: "another-route" as const,
        why: EXPORT_ONLY,
      })),
      name: "ChatGPT",
      route: "export",
      waiting,
    };
    return description;
  })
);

export const importLive = implement(importExport, ({ file, keepMissing }) =>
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
      const local = yield* download(value.bucket, chosen.key).pipe(
        Effect.mapError((failure) => failed(name, failure.message))
      );
      // The import opens with the first file read, so an export that cannot be read at all
      // never opens one; each file goes to the index as soon as it is read, then is dropped.
      let importId: string | null = null;
      let conversations = 0;
      let skipped = 0;
      const handOver = (part: Parsed) =>
        Effect.gen(function* oneFile() {
          if (importId === null) {
            const opened = yield* call(ingestBegin, {
              file: name,
              source: SOURCE,
            }).pipe(Effect.mapError(layerFailed(name)));
            ({ importId } = opened);
          }
          const id = importId;
          conversations += part.conversations.length;
          skipped += part.skipped;
          for (
            let at = 0;
            at < part.conversations.length;
            at += value.batchSize
          ) {
            yield* call(ingestAdd, {
              conversations: part.conversations.slice(at, at + value.batchSize),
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
        // removing nothing, so it is recorded and announced, then say what failed.
        if (importId !== null) {
          yield* call(ingestFinish, {
            importId,
            keepMissing: true,
            skipped,
          }).pipe(Effect.ignore);
        }
        return yield* read.failure;
      }
      if (importId === null || conversations === 0) {
        // Not finished, so nothing is removed: an open import lapses or a newer one replaces it.
        return yield* failed(name, "it holds no conversations");
      }
      // Removing what an export lacks is only safe when it is whole: not one part of a split
      // export, and not one with entries this worker could not read.
      const whole = skipped === 0 && !isPart(chosen.key);
      const result = yield* call(ingestFinish, {
        importId,
        keepMissing: keepMissing ?? !whole,
        skipped,
      }).pipe(Effect.mapError(layerFailed(name)));
      // Only an export read whole is deleted: one with entries this worker could not read stays,
      // since it is their only copy.
      const deleted = value.deleteAfterImport && skipped === 0;
      if (deleted) {
        yield* call(deleteObject, {
          bucket: value.bucket,
          key: chosen.key,
        }).pipe(Effect.mapError(storageFailed(name)));
      }
      log.set({
        import: { ...result.conversations, deleted },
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
