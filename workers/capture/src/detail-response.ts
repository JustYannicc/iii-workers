import type { FileHandle } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { pipeline } from "node:stream/promises";

import { Effect } from "effect";
import type { IIIWorker } from "iii-effect";

import { CaptureError } from "./contracts.ts";
import { beginResponse, sendBytes } from "./device-response.ts";
import type { Delivery } from "./device-response.ts";
import { labelOf, readTitle, wordTimes } from "./history.ts";
import { openPrivateFile, responseDirectory } from "./response-store.ts";
import { prefix } from "./sample.ts";
import { writeVerifiedText } from "./store-objects.ts";
import { limitedUntil } from "./store-record.ts";
import type { CaptureRecord, ObjectRef } from "./store-record.ts";

const unavailable = new CaptureError({ reason: "unavailable" });

const mapUnavailable = () => unavailable;
const MEMORY_LIMIT = 2 * 1024 * 1024;

// Keep small responses available when the disk fills. Spill only after the
// actual encoded JSON crosses the memory limit, before sending any headers.
const makeSpool = (directory: string, reserve: Delivery["reserve"]) => {
  const parts: Buffer[] = [];
  let size = 0;
  let opening: Promise<FileHandle> | undefined;
  return {
    async append(value: string) {
      const bytes = Buffer.from(value);
      size += bytes.length;
      if (reserve && !reserve(size)) {
        throw unavailable;
      }
      if (size <= MEMORY_LIMIT) {
        parts.push(bytes);
        return;
      }
      if (opening === undefined) {
        opening = openPrivateFile(directory);
        const file = await opening;
        await file.writeFile(Buffer.concat(parts));
        parts.length = 0;
      }
      const file = await opening;
      await file.writeFile(bytes);
    },
    async send(res: ServerResponse, signal: AbortSignal, delivery?: Delivery) {
      const file = await opening;
      beginResponse(res, 200, size, "application/json", delivery);
      if (file === undefined) {
        sendBytes(res, Buffer.concat(parts, size));
        return;
      }
      await pipeline(
        file.createReadStream({ autoClose: false, start: 0 }),
        res,
        { signal }
      );
    },
    async close() {
      const file = await opening;
      await file?.close();
    },
  };
};

type Spool = ReturnType<typeof makeSpool>;

const append = (spool: Spool, value: string) =>
  Effect.tryPromise({
    try: async () => {
      await spool.append(value);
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
        await spool.append(escaped(chunk));
      }).pipe(Effect.mapError(mapUnavailable));

const prepareAndSend = (
  res: ServerResponse,
  delivery: Delivery | undefined,
  use: (spool: Spool) => Effect.Effect<void, CaptureError, IIIWorker>
): Effect.Effect<void, CaptureError, IIIWorker> =>
  Effect.acquireUseRelease(
    responseDirectory.pipe(
      Effect.map((directory) => makeSpool(directory, delivery?.reserve)),
      Effect.mapError(mapUnavailable)
    ),
    (spool) =>
      use(spool).pipe(
        Effect.andThen(
          Effect.tryPromise({
            try: async (signal) => {
              await spool.send(res, signal, delivery);
            },
            catch: mapUnavailable,
          })
        )
      ),
    (spool) =>
      Effect.tryPromise({
        try: async () => {
          await spool.close();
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

// Read ordinary notes eight at a time. Large rows stream directly to the same file
// in list order, so even eight enormous neighbours cannot multiply the memory bound.
const READ_BATCH = 8;
const smallOriginal = (bucket: string, record: CaptureRecord) =>
  Effect.gen(function* readSmall() {
    if (record.text === null) {
      return "";
    }
    if (record.text.bytes > 64 * 1024) {
      return;
    }
    let text = "";
    yield* writeVerifiedText(bucket, record.text, (part) => {
      text += part;
    }).pipe(Effect.mapError(mapUnavailable));
    return text;
  });

/** Serve the legacy five-field array in its original order. */
export const sendOriginals = (
  res: ServerResponse,
  bucket: string,
  records: readonly CaptureRecord[],
  delivery?: Delivery
): Effect.Effect<void, CaptureError, IIIWorker> =>
  prepareAndSend(res, delivery, (spool) =>
    Effect.gen(function* writeOriginals() {
      yield* append(spool, "[");
      for (let offset = 0; offset < records.length; offset += READ_BATCH) {
        const batch = records.slice(offset, offset + READ_BATCH);
        const rows = yield* Effect.forEach(
          batch,
          (record) => smallOriginal(bucket, record),
          { concurrency: READ_BATCH }
        );
        for (const [index, record] of batch.entries()) {
          const comma = offset + index === 0 ? "" : ",";
          const start = comma + originalPrefix(record);
          const text = rows[index];
          if (text === undefined) {
            yield* append(spool, start);
            yield* appendObjectText(spool, bucket, record.text);
            yield* append(spool, '"}');
          } else {
            yield* append(spool, `${start}${escaped(text)}"}`);
          }
        }
      }
      yield* append(spool, "]");
    })
  );

/** Serve full detail only after originals and transcript validate into the private spool. */
export const sendDetail = (
  res: ServerResponse,
  bucket: string,
  record: CaptureRecord,
  delivery?: Delivery
): Effect.Effect<void, CaptureError, IIIWorker> =>
  prepareAndSend(res, delivery, (spool) =>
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
      if (record.quote !== undefined) {
        yield* append(spool, ',"quote":"');
        yield* appendObjectText(spool, bucket, record.quote);
        yield* append(spool, '"');
      }
      if (record.pictures !== undefined) {
        const pictures = record.pictures.map(({ bytes, sha256, type }) => ({
          bytes,
          sha256,
          type,
        }));
        yield* append(spool, `,"pictures":${JSON.stringify(pictures)}`);
      }
      if (record.transcript !== undefined) {
        yield* append(spool, ',"transcript":"');
        yield* appendObjectText(spool, bucket, record.transcript, (chunk) => {
          if (record.text === null && opening.length < 300) {
            opening = prefix(opening + chunk, 300);
          }
        });
        yield* append(spool, '"');
      }
      const visibleTitle = title || labelOf(opening, record);
      const { heard, marks, seconds, transcription, words } = record;
      if (heard !== undefined) {
        yield* append(spool, ',"heard":"');
        yield* appendObjectText(spool, bucket, heard);
        yield* append(spool, '"');
      }
      const times = yield* wordTimes(bucket, words);
      if (times.length > 0) {
        yield* append(spool, `,"words":${JSON.stringify(times)}`);
      }
      const status =
        record.transcript === undefined ? transcription?.status : undefined;
      const more = JSON.stringify({
        cleanupLimitedUntil: limitedUntil(record),
        marks,
        seconds,
        transcription: status,
      });
      yield* append(
        spool,
        `,"title":${JSON.stringify(visibleTitle)}${more === "{}" ? "" : `,${more.slice(1, -1)}`}}`
      );
    })
  );
