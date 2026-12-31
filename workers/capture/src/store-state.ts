// The capture index in iii's state worker: a private namespace claimed by this worker, so no other
// worker reads or overwrites it through the public `state::*` functions, and every write is saved to
// disk before it is answered. Only small refs live here; text and audio are objects in storage.
import { isDeepStrictEqual } from "node:util";

import { Effect, Option, Schema } from "effect";
import { isObserved, raise } from "iii-effect";
import type { CallFailed, IIIWorker } from "iii-effect";
import { privateState } from "iii-effect/private-state";

import { transcriptionMoved } from "./contracts.ts";
import { StoredCapture } from "./store-record.ts";
import type { CaptureRecord } from "./store-record.ts";

/** The claiming worker's name, which the accessors carry. */
const WORKER = "capture";
/** The one claimed scope: a key per capture id. */
const SCOPE = "capture.items";

const items = privateState(WORKER, [SCOPE], {
  timeout: "15 seconds",
}).scope(SCOPE, StoredCapture);

/** The record kept under `key`, if any. */
export const getRef = (key: string) =>
  items.get(key).pipe(Effect.map(Option.fromNullishOr));

/** Every record in the scope. */
export const listRefs = items.list;

/**
 * Write `record` at `key` only when the key is empty, saved to disk before the answer. Answers
 * whether this write won, and otherwise the record that did.
 */
export const createRef = (
  key: string,
  record: CaptureRecord
): Effect.Effect<
  | { readonly swapped: true }
  | { readonly swapped: false; readonly current: Option.Option<CaptureRecord> },
  CallFailed,
  IIIWorker
> =>
  Effect.gen(function* createOnce() {
    if (yield* items.swap(key, record)) {
      return { swapped: true } as const;
    }
    return { current: yield* getRef(key), swapped: false } as const;
  });

/** What a reader sees change after a save: a renewed lease or another try changes none of it. */
const progressOf = ({ title, transcript, transcription }: CaptureRecord) => ({
  status: transcription?.status,
  title: title?.key,
  transcript: transcript?.key,
});

/** Tell who watches `id`, the console page among them. A lost event costs no write. */
const tellMoved = (id: string) =>
  Effect.gen(function* tellTranscriptionMoved() {
    if (yield* isObserved(transcriptionMoved)) {
      yield* raise(transcriptionMoved, { id }, { timeout: "2 seconds" }).pipe(
        Effect.catch(() =>
          Effect.logWarning("The transcription event was not confirmed.")
        )
      );
    }
  });

/** Only enrich the version we read. A later transcript invalidates an in-flight title. */
export const enrich = (expected: CaptureRecord, value: CaptureRecord) => {
  // Once a capture is saved, every change of its transcription and its title is written here.
  const tell = isDeepStrictEqual(progressOf(expected), progressOf(value))
    ? Effect.void
    : tellMoved(expected.id);
  return items.swap(expected.id, value, expected).pipe(
    Effect.tap((swapped) => (swapped ? tell : Effect.void)),
    // A write without an answer may have landed.
    Effect.tapError(() => tell)
  );
};

/** The fields of a record that belong to its title. */
const titleOf = (record: CaptureRecord) =>
  Object.fromEntries(
    Object.entries(record).filter(([name]) => name.startsWith("title"))
  );

/** What a title was made from, and its own state: the same after progress, marks or clean-up. */
const titledBy = (record: CaptureRecord) => ({
  heard: record.heard ?? record.transcript,
  sample: record.sample,
  text: record.text,
  title: titleOf(record),
});

const withoutTitle = (record: CaptureRecord) =>
  Schema.decodeUnknownSync(StoredCapture)(
    Object.fromEntries(
      Object.entries(record).filter(
        ([name]) => name === "titleEnabledAtSave" || !name.startsWith("title")
      )
    )
  );

// A new transcript or another title lease invalidates a title. Transcription progress, marks and
// clean-up of the same words don't.
export const updateTitle = (reserved: CaptureRecord, value: CaptureRecord) =>
  Effect.gen(function* publishTitle() {
    if (yield* enrich(reserved, value)) {
      return true;
    }
    for (let retry = 0; retry < 3; retry += 1) {
      const found = yield* getRef(reserved.id);
      if (
        Option.isNone(found) ||
        !isDeepStrictEqual(titledBy(found.value), titledBy(reserved))
      ) {
        return false;
      }
      const next = { ...withoutTitle(found.value), ...titleOf(value) };
      if (yield* enrich(found.value, next)) {
        return true;
      }
    }
    return false;
  });
