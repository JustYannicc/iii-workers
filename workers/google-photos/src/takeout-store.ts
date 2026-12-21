// One file of a Takeout archive copied into iii's storage worker: its data read from the archive
// in ranges, unpacked as it goes (Takeout stores or deflates each file), and sent to a signed
// upload address storage gives, so the bytes never pass through a function's input or output.
// The copy is checked against the archive's own size and CRC-32 of the file.
// https://github.com/iii-hq/workers/tree/main/storage
import { crc32 } from "node:zlib";

import type { ServiceUnavailable } from "connect/contracts";
import type { ServiceRefused } from "connect/service";
import { Effect, Option, Ref, Schema, Stream } from "effect";
import { call, defineFunction } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { upload, uploadAddress } from "./storage.ts";
import type { Target } from "./storage.ts";
import { PAGE_BYTES } from "./takeout-zip.ts";
import type { Entry, Ranges } from "./takeout-zip.ts";
import { UnreadableArchive } from "./unreadable-archive.ts";

export const deleteObject = defineFunction({
  description: "Deletes one object (iii's storage worker).",
  id: "storage::deleteObject",
  input: Schema.Struct({ bucket: Schema.String, key: Schema.String }),
  output: Schema.Struct({ deleted: Schema.Boolean }),
});

/** What went wrong with the file itself while it streamed, as opposed to sending it. */
interface Verdict {
  wrong: string | null;
}

/** A stream that notes in `verdict` when the one it reads from fails, then fails the same. */
const watched = (
  stream: ReadableStream<Uint8Array>,
  verdict: Verdict,
  reason: string
) => {
  const reader = stream.getReader();
  // Once the reader of this stream has cancelled it, a read finishing late is nobody's fault.
  const state = { cancelled: false };
  return new ReadableStream<Uint8Array>({
    cancel: async (cause) => {
      state.cancelled = true;
      await reader.cancel(cause);
    },
    pull: async (controller) => {
      if (state.cancelled) {
        return;
      }
      try {
        const next = await reader.read();
        if (next.done) {
          controller.close();
        } else {
          controller.enqueue(next.value);
        }
      } catch (error) {
        if (!state.cancelled) {
          verdict.wrong ??= reason;
          controller.error(error);
        }
      }
    },
  });
};

/** The entry's data, unpacked, as a web stream; the first failure of a read is kept in `failed`. */
const unpacked = <E, R>(
  archive: Ranges<E, R>,
  entry: Entry,
  start: number,
  failed: Ref.Ref<Option.Option<E | UnreadableArchive>>,
  verdict: Verdict
) =>
  Effect.gen(function* stream() {
    const end = start + entry.compressed;
    const offsets = Array.from(
      { length: Math.ceil(entry.compressed / PAGE_BYTES) },
      (_, index) => start + index * PAGE_BYTES
    );
    const raw = yield* Stream.fromIterable(offsets).pipe(
      Stream.mapEffect((offset) =>
        archive.read(offset, Math.min(PAGE_BYTES, end - offset))
      ),
      Stream.tapError((failure) => Ref.set(failed, Option.some(failure))),
      Stream.toReadableStreamEffect()
    );
    return entry.method === 8
      ? watched(
          raw.pipeThrough(new DecompressionStream("deflate-raw")),
          verdict,
          "a file could not be unpacked"
        )
      : raw;
  });

/**
 * Holds the copy to the archive as it streams: no more bytes than the archive says, and at the
 * end exactly that many with its CRC-32. Otherwise the upload fails before storage keeps it.
 */
const checked = (entry: Entry, verdict: Verdict) => {
  const seen = { bytes: 0, crc: 0 };
  return new TransformStream<Uint8Array, Uint8Array>({
    flush: (controller) => {
      if (seen.bytes !== entry.size || seen.crc !== entry.crc32) {
        verdict.wrong ??=
          "a file unpacked to other bytes than the archive says it holds";
        controller.error(new Error(verdict.wrong));
      }
    },
    transform: (chunk, controller) => {
      seen.bytes += chunk.length;
      if (seen.bytes > entry.size) {
        verdict.wrong ??= "a file unpacked to more bytes than the archive says";
        controller.error(new Error(verdict.wrong));
        return;
      }
      seen.crc = crc32(chunk, seen.crc);
      controller.enqueue(chunk);
    },
  });
};

/** Copies a stored or deflated entry, whose data starts at `start`, to `target` in storage. */
export const copyEntry = <E, R>(
  archive: Ranges<E, R>,
  entry: Entry,
  start: number,
  target: Target
) =>
  Effect.gen(function* copy() {
    const { url } = yield* uploadAddress(target);
    const failed = yield* Ref.make(Option.none<E | UnreadableArchive>());
    const verdict: Verdict = { wrong: null };
    const body = yield* unpacked(archive, entry, start, failed, verdict);
    yield* upload(
      url,
      target,
      entry.size,
      body.pipeThrough(checked(entry, verdict))
    ).pipe(
      // A failed read of the archive, or a file that is not what the archive says, explains a
      // send that failed better than the send does; a file that is wrong is not left behind.
      Effect.catch(
        (
          error
        ): Effect.Effect<
          never,
          E | UnreadableArchive | ServiceUnavailable | ServiceRefused,
          IIIWorker
        > =>
          Ref.get(failed).pipe(
            Effect.flatMap(
              (
                first
              ): Effect.Effect<
                never,
                E | UnreadableArchive | ServiceUnavailable | ServiceRefused,
                IIIWorker
              > => {
                if (Option.isSome(first)) {
                  return Effect.fail(first.value);
                }
                if (verdict.wrong === null) {
                  return Effect.fail(error);
                }
                return call(deleteObject, {
                  bucket: target.bucket,
                  key: target.key,
                }).pipe(
                  Effect.ignore,
                  Effect.andThen(
                    Effect.fail(
                      new UnreadableArchive({ reason: verdict.wrong })
                    )
                  )
                );
              }
            )
          )
      )
    );
    return { bucket: target.bucket, bytes: entry.size, key: target.key };
  });
