import { Context, Effect, Option } from "effect";

import { CaptureError } from "./contracts.ts";
import { putDerived, readText, titleContext } from "./history.ts";
import type { CaptureRecord } from "./store-record.ts";
import { enrich, getRef } from "./store-state.ts";
import { StoreBucket } from "./store.ts";

export const WakeTitles = Context.Reference<Effect.Effect<void>>(
  "capture/WakeTitles",
  {
    defaultValue: () => Effect.void,
  }
);

const missing = new CaptureError({ reason: "missing" });
const unavailable = new CaptureError({ reason: "unavailable" });

const voiceRecord = (id: string) =>
  Effect.gen(function* voiceRecordFor() {
    const current = yield* getRef(id);
    if (
      Option.isNone(current) ||
      current.value.id !== id ||
      current.value.wav === null
    ) {
      return yield* missing;
    }
    return current.value;
  });

export const transcriptFor = (id: string) =>
  Effect.gen(function* existingTranscript() {
    const record = yield* voiceRecord(id);
    return record.transcript === undefined
      ? undefined
      : yield* readText(yield* StoreBucket, record.transcript);
  }).pipe(
    Effect.catchTags({
      CallFailed: () => Effect.fail(unavailable),
      TransferFailed: () => Effect.fail(unavailable),
    })
  );

export const rememberTranscript = (id: string, text: string) =>
  Effect.gen(function* keepTranscript() {
    if (!text.trim()) {
      return yield* new CaptureError({ reason: "voice_unavailable" });
    }
    const bucket = yield* StoreBucket;
    const transcript = yield* putDerived(bucket, id, "transcript", text);
    // One title may win just as the transcript arrives. Re-read before retrying.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const record = yield* voiceRecord(id);
      if (record.transcript !== undefined) {
        return yield* readText(bucket, record.transcript);
      }
      const { title: _oldTitle, ...original } = record;
      if (yield* enrich(record, { ...original, transcript })) {
        yield* yield* WakeTitles;
        return text;
      }
    }
    return yield* unavailable;
  }).pipe(
    Effect.catchTags({
      CallFailed: () => Effect.fail(unavailable),
      TransferFailed: () => Effect.fail(unavailable),
    })
  );

export const needsTitle = (record: CaptureRecord) =>
  record.title === undefined &&
  (record.text !== null || record.transcript !== undefined);

export const titleOne = <E, R>(
  record: CaptureRecord,
  generate: (context: string) => Effect.Effect<string, E, R>
) =>
  Effect.gen(function* titleOneCapture() {
    if (!needsTitle(record)) {
      return;
    }
    const bucket = yield* StoreBucket;
    const context = yield* titleContext(bucket, record);
    if (!context.trim()) {
      return;
    }
    const value = yield* generate(context);
    const title = yield* putDerived(bucket, record.id, "title", value);
    yield* enrich(record, { ...record, title });
  });
