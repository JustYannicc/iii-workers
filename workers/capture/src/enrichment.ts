import { randomUUID } from "node:crypto";

import { Context, Effect, Option } from "effect";

import { CaptureError } from "./contracts.ts";
import { putDerived, readText, titleContext, withSample } from "./history.ts";
import { removeObject } from "./store-objects.ts";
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
      const {
        title: _oldTitle,
        titleAttempts: _oldAttempts,
        ...original
      } = record;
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

// The durable count is the stop flag. A new transcript gets a fresh budget.
export const MAX_TITLE_ATTEMPTS = 2;

export const needsTitle = (record: CaptureRecord) =>
  record.title === undefined &&
  (record.titleAttempts ?? 0) < MAX_TITLE_ATTEMPTS &&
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
    const indexed = yield* withSample(bucket, record);
    const context = yield* titleContext(bucket, indexed);
    if (!context.trim()) {
      return;
    }
    // Reserve before calling the router. Crashes and failed responses use the same budget.
    const reserved = {
      ...indexed,
      titleAttempts: (indexed.titleAttempts ?? 0) + 1,
    };
    if (!(yield* enrich(indexed, reserved))) {
      return;
    }
    const value = yield* generate(context);
    // An attempt owns its object, even if another attempt produced identical words.
    const title = yield* putDerived(
      bucket,
      `${record.id}/${randomUUID()}`,
      "title",
      value
    );
    if (!(yield* enrich(reserved, { ...reserved, title }))) {
      yield* removeObject(bucket, title.key).pipe(
        Effect.catch(() =>
          Effect.logWarning("Could not remove an unused title.")
        )
      );
    }
  });
