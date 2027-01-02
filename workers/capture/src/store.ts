// Durable captures, kept by the server. A capture is two parts: a small record in this worker's
// private state namespace (store-state.ts), saved to disk before a write is confirmed, and its
// text and audio as objects in iii's storage worker (store-objects.ts), moved only through signed
// addresses. Contents go to storage first and the record last, so a record always points at
// contents that are there; the record's compare-and-set decides which writer of an id wins, and
// nothing ever replaces it.
import { Context, Effect, Option, Schema, Semaphore } from "effect";
import type { IIIWorker } from "iii-effect";
import { CallFailed } from "iii-effect/contract";

import { warnFull, warnNearlyFull } from "./capacity-notice.ts";
import { nearlyFull } from "./capacity.ts";
import { RECENT_LIMIT } from "./contracts.ts";
import type { Detail, Item, Preview } from "./contracts.ts";
import {
  derivedText,
  labelOf,
  previewOf,
  putDerived,
  readText,
  readTitle,
  wordTimes,
} from "./history.ts";
import { markedPassages } from "./marks.ts";
import { sampleText, SAMPLE_LIMIT } from "./sample.ts";
import { savePolicy } from "./settings.ts";
import type { Recording } from "./spool.ts";
import {
  getObject,
  putObject,
  readBack,
  refOf,
  removeObject,
  TransferFailed,
} from "./store-objects.ts";
import type { Kind } from "./store-objects.ts";
import { keysOf, limitedUntil, requested, sameRecord } from "./store-record.ts";
import type { CaptureRecord, ObjectRef } from "./store-record.ts";
import { createRef, enrich, getRef, listRefs } from "./store-state.ts";

/** The largest WAV kept: 256 MiB. */
export const MAX_WAV_BYTES = 256 * 1024 * 1024;
const RECENT_READS = 8;

/** The storage worker's bucket for capture contents; `capture` unless provided otherwise. */
export const StoreBucket = Context.Reference<string>("capture/StoreBucket", {
  defaultValue: () => "capture",
});

export class StoreError extends Schema.TaggedError<StoreError>()("StoreError", {
  reason: Schema.Literals(["missing", "conflict", "unavailable", "too_large"]),
}) {}

const missing = new StoreError({ reason: "missing" });
const conflict = new StoreError({ reason: "conflict" });
export const unavailable = new StoreError({ reason: "unavailable" });

// Said with the failing function and code only: never a key's content, an address or a payload.
const fromCall = (failed: CallFailed | TransferFailed) =>
  Effect.logWarning("capture store unavailable").pipe(
    Effect.annotateLogs({
      code: failed._tag === "CallFailed" ? failed.code : failed.reason,
      function: failed._tag === "CallFailed" ? failed.functionId : "transfer",
    }),
    Effect.andThen(Effect.fail(unavailable))
  );

const recordOf = (
  item: Item,
  audio: Uint8Array | Recording | undefined,
  pictures: readonly Uint8Array[]
): CaptureRecord => {
  const text = new TextEncoder().encode(item.text);
  const original = {
    audio: item.audio,
    createdAt: item.createdAt,
    id: item.id,
    source: item.source,
    text: text.byteLength === 0 ? null : refOf(item.id, "text", text),
    version: 1,
    wav: audio === undefined ? null : refOf(item.id, "wav", audio),
  } as const;
  const quoted =
    item.quote === undefined
      ? original
      : { ...original, quote: derivedText(item.id, "quote", item.quote).ref };
  return item.pictures === undefined
    ? quoted
    : {
        ...quoted,
        pictures: item.pictures.map(({ type }, at) => ({
          ...refOf(item.id, "picture", pictures[at] ?? new Uint8Array()),
          type,
        })),
      };
};

// A record whose own id is not the key it sits under is damage, not this capture.
const recordAt = (id: string) =>
  getRef(id).pipe(
    Effect.filterOrFail(
      (found) => Option.isNone(found) || found.value.id === id,
      () => unavailable
    )
  );

const sizeOf = (record: CaptureRecord) =>
  (record.text?.bytes ?? 0) +
  (record.quote?.bytes ?? 0) +
  (record.wav?.bytes ?? 0) +
  (record.pictures ?? []).reduce((sum, { bytes }) => sum + bytes, 0);

const usedBytes = listRefs.pipe(
  Effect.map((records) =>
    records.reduce((sum, record) => sum + sizeOf(record), 0)
  )
);

const knownPolicy = Effect.flatten(savePolicy).pipe(
  Effect.filterOrFail(
    (policy) => policy !== undefined,
    () => unavailable
  )
);

export const storageUsage = Effect.gen(function* measureOriginals() {
  const { maxBytes } = yield* knownPolicy;
  return { maxBytes, usedBytes: yield* usedBytes };
}).pipe(Effect.catchTag("CallFailed", fromCall));

const checkCapacity = (bytes: number) =>
  Effect.gen(function* checkStoredTotal() {
    const policy = yield* knownPolicy;
    // An original larger than the entire allowance still needs no index read.
    const total = bytes > policy.maxBytes ? bytes : (yield* usedBytes) + bytes;
    if (total > policy.maxBytes) {
      yield* warnFull;
      return yield* unavailable;
    }
    return { ...policy, warn: nearlyFull(total, policy.maxBytes) };
  });

// A retry still needs its body checked against the original, even at capacity.
export const checkRecordingRoom = (id: string, bytes: number) =>
  Effect.gen(function* beforeRecording() {
    if (Option.isNone(yield* recordAt(id))) {
      yield* checkCapacity(bytes);
    }
  }).pipe(Effect.catchTag("CallFailed", fromCall));

// Device and console saves share one writer. Never hold it while receiving a body.
export const SaveWriter = Context.Reference<Semaphore.Semaphore>(
  "capture/SaveWriter",
  {
    defaultValue: () => Semaphore.makeUnsafe(1),
  }
);

const withWriter = <A, E, R>(work: Effect.Effect<A, E, R>) =>
  Effect.gen(function* serialize() {
    const writer = yield* SaveWriter;
    return yield* writer.withPermit(work);
  });

/** What a capture was sent with: each part, where it is kept, and its bytes. */
const piecesOf = (
  item: Item,
  record: CaptureRecord,
  audio: Uint8Array | Recording | undefined,
  pictures: readonly Uint8Array[]
) => {
  const encoder = new TextEncoder();
  const parts = [
    { bytes: encoder.encode(item.text), kind: "text", ref: record.text },
    {
      bytes: encoder.encode(item.quote ?? ""),
      kind: "text",
      ref: record.quote ?? null,
    },
    { bytes: audio, kind: "wav", ref: record.wav },
    ...(record.pictures ?? []).map((ref, at) => ({
      bytes: pictures[at],
      kind: ref.type,
      ref,
    })),
  ] as const;
  return parts.flatMap(({ bytes, kind, ref }) =>
    ref === null || bytes === undefined ? [] : [{ bytes, kind, ref }]
  );
};

/** Whether storage still has exactly these contents; if not, put them there again. */
const mend = (
  bucket: string,
  kind: Kind,
  ref: ObjectRef,
  bytes: Uint8Array | Recording
) =>
  readBack(bucket, ref).pipe(
    Effect.catchTag("TransferFailed", () =>
      Effect.logWarning("A retry puts a capture's contents back.").pipe(
        Effect.andThen(putObject(bucket, kind, ref, bytes))
      )
    )
  );

/**
 * Keep `item` and its WAV. The same id with the same metadata and bytes is a retry and answers
 * `created: false`; anything else under a kept id fails with `conflict` and changes nothing.
 */
export const save = (
  item: Item,
  audio: Uint8Array | Recording | undefined,
  seconds?: number,
  pictures: readonly Uint8Array[] = []
): Effect.Effect<
  { readonly id: string; readonly created: boolean },
  StoreError,
  IIIWorker
> =>
  Effect.gen(function* saveCapture() {
    const wanted = item.audio === "wav";
    if (wanted !== (audio !== undefined)) {
      return yield* conflict;
    }
    if (audio !== undefined && audio.byteLength > MAX_WAV_BYTES) {
      return yield* conflict;
    }
    const original = recordOf(item, audio, pictures);
    const kept = yield* recordAt(item.id);
    if (Option.isSome(kept)) {
      if (sameRecord(kept.value, original)) {
        // The state worker keeps a record in memory even when saving it to disk failed, and this
        // may be the retry of just that. Any durable write saves the scope, won or not.
        yield* enrich(kept.value, kept.value);
        // The record outlives contents that a power cut took. Whoever asks again still has them,
        // and may delete its own copy on the strength of this answer.
        const bucket = yield* StoreBucket;
        for (const { bytes, kind, ref } of piecesOf(
          item,
          original,
          audio,
          pictures
        )) {
          yield* mend(bucket, kind, ref, bytes);
        }
        return { created: false, id: item.id };
      }
      return yield* conflict;
    }
    const { titleEnabledAtSave, transcribeNewRecordings, warn } =
      yield* checkCapacity(sizeOf(original));
    const indexedOriginal: CaptureRecord =
      seconds === undefined
        ? { ...original, titleEnabledAtSave }
        : {
            ...original,
            seconds: Math.round(seconds * 100) / 100,
            titleEnabledAtSave,
          };
    const mine =
      transcribeNewRecordings && original.wav
        ? { ...indexedOriginal, transcription: requested }
        : indexedOriginal;
    const bucket = yield* StoreBucket;
    for (const { bytes, kind, ref } of piecesOf(item, mine, audio, pictures)) {
      yield* putObject(bucket, kind, ref, bytes);
    }
    const sample =
      item.text.length > SAMPLE_LIMIT
        ? yield* putDerived(bucket, item.id, "sample", sampleText(item.text))
        : undefined;
    const indexed = sample ? { ...mine, sample } : mine;
    const written = yield* createRef(item.id, indexed);
    if (written.swapped) {
      if (warn) {
        yield* warnNearlyFull;
      }
      return { created: true, id: item.id };
    }
    if (
      Option.isSome(written.current) &&
      sameRecord(written.current.value, mine)
    ) {
      return { created: false, id: item.id };
    }
    // Another writer won with other contents: take back only what the winner does not use.
    const theirs = new Set(
      Option.match(written.current, {
        onNone: () => [],
        onSome: keysOf,
      })
    );
    const orphans = keysOf(indexed).filter((key) => !theirs.has(key));
    yield* Effect.forEach(
      orphans,
      (key) =>
        removeObject(bucket, key).pipe(
          Effect.catchTag("CallFailed", () =>
            Effect.logWarning("a losing capture's object was left in storage")
          )
        ),
      { discard: true }
    );
    return yield* conflict;
  }).pipe(
    withWriter,
    Effect.catchTags({ CallFailed: fromCall, TransferFailed: fromCall })
  );

const itemOf = (bucket: string, found: CaptureRecord) =>
  Effect.gen(function* readItem() {
    const text =
      found.text === null
        ? ""
        : new TextDecoder().decode(yield* getObject(bucket, found.text));
    const item: Item = {
      audio: found.audio,
      createdAt: found.createdAt,
      id: found.id,
      source: found.source,
      text,
    };
    return item;
  });

/** The capture kept under `id`; `missing` when there is none. */
export const read = (id: string): Effect.Effect<Item, StoreError, IIIWorker> =>
  Effect.gen(function* readCapture() {
    const found = yield* recordAt(id);
    if (Option.isNone(found)) {
      return yield* missing;
    }
    return yield* itemOf(yield* StoreBucket, found.value);
  }).pipe(Effect.catchTags({ CallFailed: fromCall, TransferFailed: fromCall }));

/** The WAV kept with `id`; `missing` when there is no such capture or it has no audio. */
export const audioBytes = (
  id: string,
  reserve?: (bytes: number) => boolean
): Effect.Effect<Uint8Array, StoreError, IIIWorker> =>
  Effect.gen(function* readAudio() {
    const found = yield* recordAt(id);
    if (Option.isNone(found) || found.value.wav === null) {
      return yield* missing;
    }
    if (reserve && !reserve(found.value.wav.bytes)) {
      return yield* unavailable;
    }
    return yield* getObject(yield* StoreBucket, found.value.wav);
  }).pipe(Effect.catchTags({ CallFailed: fromCall, TransferFailed: fromCall }));

/** A picture kept with `id`, by its digest; `missing` when the capture has none like it. */
export const pictureOf = (
  id: string,
  digest: string,
  reserve?: (bytes: number) => boolean
) =>
  Effect.gen(function* readPicture() {
    const found = Option.getOrUndefined(yield* recordAt(id));
    const ref = found?.pictures?.find(({ sha256 }) => sha256 === digest);
    if (ref === undefined) {
      return yield* missing;
    }
    if (reserve && !reserve(ref.bytes)) {
      return yield* unavailable;
    }
    const bytes = yield* getObject(yield* StoreBucket, ref);
    return { bytes, type: ref.type };
  }).pipe(Effect.catchTags({ CallFailed: fromCall, TransferFailed: fromCall }));

type DetailDraft = { -readonly [Key in keyof Detail]: Detail[Key] };

/**
 * What the recording kept with `id` is in storage right now: read back for this answer, never from
 * the index. A device deletes its own copy on the strength of it, so the record that points at the
 * audio is saved to disk first: the state worker may hold it in memory only.
 */
export const recordingChecksum = (id: string) =>
  Effect.gen(function* checkRecording() {
    const found = yield* recordAt(id);
    if (Option.isNone(found) || found.value.wav === null) {
      return yield* missing;
    }
    if (!(yield* enrich(found.value, found.value))) {
      return yield* unavailable;
    }
    return yield* readBack(yield* StoreBucket, found.value.wav);
  }).pipe(Effect.catchTags({ CallFailed: fromCall, TransferFailed: fromCall }));

export const detail = (
  id: string
): Effect.Effect<Detail, StoreError, IIIWorker> =>
  Effect.gen(function* readDetail() {
    const found = yield* recordAt(id);
    if (Option.isNone(found)) {
      return yield* missing;
    }
    // The engine serializes one whole RPC response. The device route streams instead.
    const size =
      (found.value.text?.bytes ?? 0) +
      (found.value.quote?.bytes ?? 0) +
      (found.value.transcript?.bytes ?? 0);
    if (size > 4 * 1024 * 1024) {
      return yield* new StoreError({ reason: "too_large" });
    }
    const bucket = yield* StoreBucket;
    const item = yield* itemOf(bucket, found.value);
    const title = yield* readTitle(bucket, found.value);
    const transcript =
      found.value.transcript === undefined
        ? ""
        : yield* readText(bucket, found.value.transcript);
    const { marks, seconds, words } = found.value;
    const original: DetailDraft = {
      ...item,
      title: title || labelOf(item.text || transcript, found.value),
    };
    if (found.value.quote !== undefined) {
      original.quote = yield* readText(bucket, found.value.quote);
    }
    if (found.value.pictures !== undefined) {
      original.pictureCount = found.value.pictures.length;
    }
    if (seconds !== undefined) {
      original.seconds = seconds;
    }
    if (marks !== undefined) {
      // Not the words' times: thousands of numbers no reader of a note needs.
      original.marked = markedPassages(marks, yield* wordTimes(bucket, words));
    }
    if (transcript) {
      const cleanupLimitedUntil = limitedUntil(found.value);
      return cleanupLimitedUntil === undefined
        ? { ...original, transcript }
        : { ...original, cleanupLimitedUntil, transcript };
    }
    if (found.value.transcription) {
      return { ...original, transcription: found.value.transcription.status };
    }
    return original;
  }).pipe(Effect.catchTags({ CallFailed: fromCall, TransferFailed: fromCall }));

const newestFirst = (a: CaptureRecord, b: CaptureRecord) =>
  b.createdAt - a.createdAt || a.id.localeCompare(b.id);

/** Every capture's record, newest first. */
export const newestRefs = listRefs.pipe(
  Effect.map((records) => records.toSorted(newestFirst)),
  Effect.catchTag("CallFailed", fromCall)
);

export const recentRefs = newestRefs.pipe(
  Effect.map((records) => records.slice(0, RECENT_LIMIT))
);

/** A failed state or storage call becomes `unavailable`, said once without contents. */
export const orUnavailable = <A, E, R>(
  effect: Effect.Effect<A, E | CallFailed | TransferFailed, R>
) =>
  effect.pipe(
    Effect.catchIf(
      (error): error is CallFailed | TransferFailed =>
        error instanceof CallFailed || error instanceof TransferFailed,
      fromCall
    )
  );

export const originalRef = (id: string) =>
  recordAt(id).pipe(
    Effect.catchTag("CallFailed", fromCall),
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.fail(missing),
        onSome: (record: CaptureRecord) => Effect.succeed(record),
      })
    )
  );

/** Up to 100 previews, newest first (by `createdAt`, then id). */
export const recent = (): Effect.Effect<
  readonly Preview[],
  StoreError,
  IIIWorker
> =>
  Effect.gen(function* readRecent() {
    const newest = yield* recentRefs;
    const bucket = yield* StoreBucket;
    return yield* Effect.forEach(newest, (found) => previewOf(bucket, found), {
      concurrency: RECENT_READS,
    });
  }).pipe(Effect.catchTags({ CallFailed: fromCall, TransferFailed: fromCall }));
