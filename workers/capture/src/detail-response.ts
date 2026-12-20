import type { FileHandle } from "node:fs/promises";
import { mkdtemp, open, rm, rmdir, unlink } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";

import { Effect } from "effect";
import type { IIIWorker } from "iii-effect";

import { CaptureError } from "./contracts.ts";
import { displayTitle, readTitle } from "./history.ts";
import { prefix } from "./sample.ts";
import { writeVerifiedText } from "./store-objects.ts";
import type { CaptureRecord, ObjectRef } from "./store-record.ts";

const unavailable = new CaptureError({ reason: "unavailable" });
const spoolPrefix = path.join(tmpdir(), "iii-capture-response-");

interface Spool {
  readonly file: FileHandle;
}

const mapUnavailable = () => unavailable;

const makeSpool = (): Effect.Effect<Spool, CaptureError> =>
  Effect.tryPromise({
    try: async () => {
      const directory = await mkdtemp(spoolPrefix);
      let file: FileHandle | undefined;
      try {
        const filePath = path.join(directory, "response");
        file = await open(filePath, "wx+", 0o600);
        await unlink(filePath);
        await rmdir(directory);
        return { file };
      } catch (error) {
        await file?.close();
        await rm(directory, { force: true, recursive: true });
        throw error;
      }
    },
    catch: mapUnavailable,
  });

const append = (spool: Spool, value: string) =>
  Effect.tryPromise({
    try: async () => {
      await spool.file.writeFile(value, { encoding: "utf-8" });
    },
    catch: mapUnavailable,
  });

const escaped = (value: string) => JSON.stringify(value).slice(1, -1);

const appendObjectText = (
  spool: Spool,
  bucket: string,
  ref: ObjectRef | null | undefined,
  observe?: (chunk: string) => void
) =>
  ref === null || ref === undefined
    ? Effect.void
    : writeVerifiedText(bucket, ref, async (chunk) => {
        observe?.(chunk);
        await spool.file.writeFile(escaped(chunk), { encoding: "utf-8" });
      }).pipe(Effect.mapError(mapUnavailable));

const prepareAndSend = (
  res: ServerResponse,
  use: (spool: Spool) => Effect.Effect<void, CaptureError, IIIWorker>
): Effect.Effect<void, CaptureError, IIIWorker> =>
  Effect.acquireUseRelease(
    makeSpool(),
    (spool) =>
      Effect.gen(function* spoolResponse() {
        yield* use(spool);
        const size = yield* Effect.tryPromise({
          try: async () => {
            const stat = await spool.file.stat();
            return stat.size;
          },
          catch: mapUnavailable,
        });
        res.writeHead(200, {
          "cache-control": "no-store",
          "content-length": String(size),
          "content-type": "application/json",
          "x-content-type-options": "nosniff",
        });
        yield* Effect.tryPromise({
          try: async (signal) => {
            await pipeline(
              spool.file.createReadStream({ autoClose: false, start: 0 }),
              res,
              { signal }
            );
          },
          catch: mapUnavailable,
        });
      }),
    (spool) =>
      Effect.tryPromise({
        try: async () => {
          await spool.file.close();
        },
        catch: mapUnavailable,
      }).pipe(Effect.catch(() => Effect.void))
  );

const originalPrefix = (record: CaptureRecord) =>
  `${JSON.stringify({
    audio: record.audio,
    createdAt: record.createdAt,
    id: record.id,
    source: record.source,
  }).slice(0, -1)},"text":"`;

const appendOriginal = (spool: Spool, bucket: string, record: CaptureRecord) =>
  Effect.gen(function* writeOriginal() {
    yield* append(spool, originalPrefix(record));
    yield* appendObjectText(spool, bucket, record.text);
    yield* append(spool, '"}');
  });

/** Serve the legacy five-field array without buffering originals into memory. */
export const sendOriginals = (
  res: ServerResponse,
  bucket: string,
  records: readonly CaptureRecord[]
): Effect.Effect<void, CaptureError, IIIWorker> =>
  prepareAndSend(res, (spool) =>
    Effect.gen(function* writeOriginals() {
      yield* append(spool, "[");
      for (const [index, record] of records.entries()) {
        if (index > 0) {
          yield* append(spool, ",");
        }
        yield* appendOriginal(spool, bucket, record);
      }
      yield* append(spool, "]");
    })
  );

/** Serve full detail only after originals and transcript validate into the private spool. */
export const sendDetail = (
  res: ServerResponse,
  bucket: string,
  record: CaptureRecord
): Effect.Effect<void, CaptureError, IIIWorker> =>
  prepareAndSend(res, (spool) =>
    Effect.gen(function* writeDetail() {
      const title = yield* readTitle(bucket, record).pipe(
        Effect.mapError(mapUnavailable)
      );
      let opening = "";
      yield* append(spool, originalPrefix(record));
      yield* appendObjectText(spool, bucket, record.text, (chunk) => {
        if (opening.length < 300) {
          opening = prefix(opening + chunk, 300);
        }
      });
      yield* append(spool, '"');
      if (record.transcript !== undefined) {
        yield* append(spool, ',"transcript":"');
        yield* appendObjectText(spool, bucket, record.transcript, (chunk) => {
          if (record.text === null && opening.length < 300) {
            opening = prefix(opening + chunk, 300);
          }
        });
        yield* append(spool, '"');
      }
      const visibleTitle = title || displayTitle(opening, record.audio);
      yield* append(spool, `,"title":${JSON.stringify(visibleTitle)}}`);
    })
  );
