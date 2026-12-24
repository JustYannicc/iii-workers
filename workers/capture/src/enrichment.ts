import { randomUUID } from "node:crypto";

import { Clock, Context, Effect, Option } from "effect";
import * as AiError from "effect/ai/AiError";
import * as Cause from "effect/Cause";
import type { CallFailed, IIIWorker } from "iii-effect";

import { CaptureError } from "./contracts.ts";
import { putDerived, readText, titleContext, withSample } from "./history.ts";
import { savePolicy } from "./settings.ts";
import { removeObject } from "./store-objects.ts";
import type { TransferFailed } from "./store-objects.ts";
import type { CaptureRecord } from "./store-record.ts";
import { enrich, updateTitle, getRef } from "./store-state.ts";
import { StoreBucket } from "./store.ts";
import { InvalidCaptureTitle } from "./titles.ts";
import type { TimedWord } from "./words.ts";

export const WakeTitles = Context.Reference<Effect.Effect<void>>(
  "capture/WakeTitles",
  {
    defaultValue: () => Effect.void,
  }
);

export const WakeCleanup = Context.Reference<Effect.Effect<void>>(
  "capture/WakeCleanup",
  { defaultValue: () => Effect.void }
);

const missing = new CaptureError({ reason: "missing" });
const unavailable = new CaptureError({ reason: "unavailable" });

export const voiceRecord = (id: string) =>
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

type RecordDraft = {
  -readonly [Key in keyof CaptureRecord]: CaptureRecord[Key];
};

export const rememberTranscript = (
  id: string,
  text: string,
  lease?: string,
  times: readonly TimedWord[] = []
) =>
  Effect.gen(function* keepTranscript() {
    if (!text.trim()) {
      return yield* new CaptureError({ reason: "voice_unavailable" });
    }
    const bucket = yield* StoreBucket;
    // An obsolete attempt can only clean up its own object.
    const transcript = yield* putDerived(
      bucket,
      lease === undefined ? id : `${id}/${lease}`,
      "transcript",
      text
    );
    const words =
      times.length === 0
        ? undefined
        : yield* putDerived(
            bucket,
            lease === undefined ? id : `${id}/${lease}`,
            "words",
            JSON.stringify(times)
          );
    const policy = yield* yield* savePolicy;
    // One title may win just as the transcript arrives. Re-read before retrying.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const record = yield* voiceRecord(id);
      if (lease !== undefined && record.transcription?.lease !== lease) {
        yield* Effect.forEach(
          words === undefined ? [transcript] : [transcript, words],
          ({ key }) =>
            removeObject(bucket, key).pipe(
              Effect.catch(() =>
                Effect.logWarning("Could not remove a cancelled transcript.")
              )
            ),
          { discard: true }
        );
        return "";
      }
      if (record.transcript !== undefined) {
        return yield* readText(bucket, record.transcript);
      }
      const {
        transcription: _job,
        title: _oldTitle,
        titleAttempts: _oldAttempts,
        titleFailures: _oldFailures,
        titleLeaseUntil: _oldLease,
        titleRetryAt: _oldRetryAt,
        titleRetryKey: _oldRetryKey,
        ...original
      } = record;
      const next: RecordDraft = { ...original, transcript };
      if (words !== undefined) {
        next.words = words;
      }
      if (policy?.cleanTranscripts === true) {
        next.cleanup = { failures: 0, nextAt: 0 };
      }
      if (yield* enrich(record, next)) {
        if (record.title !== undefined) {
          yield* removeObject(bucket, record.title.key).pipe(
            Effect.catch(() =>
              Effect.logWarning("Could not remove a replaced capture title.")
            )
          );
        }
        yield* yield* WakeTitles;
        yield* yield* WakeCleanup;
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

// Only a model-produced unusable answer spends the two-answer budget. Operational
// failures get a persisted delay so restarts and idle passes cannot hammer the router.
export const MAX_TITLE_ATTEMPTS = 2;
const TITLE_LEASE_MS = 60_000;
const TITLE_BACKOFF_MS = 15 * 60_000;
const TITLE_MAX_BACKOFF_MS = 24 * 60 * 60_000;
export const TITLE_SETTINGS_RESET_COOLDOWN_MS = 60 * 60_000;

const mayResetTitleBackoff = (
  record: CaptureRecord,
  now: number,
  retryKey: string | undefined
) =>
  retryKey !== undefined &&
  record.titleRetryKey !== undefined &&
  record.titleRetryKey !== retryKey &&
  (record.titleRetryAt ?? 0) > now &&
  (record.titleSettingsResetAt === undefined ||
    now >= record.titleSettingsResetAt + TITLE_SETTINGS_RESET_COOLDOWN_MS);

export const needsTitle = (
  record: CaptureRecord,
  now: number,
  retryKey?: string
) =>
  record.title === undefined &&
  (record.titleAttempts ?? 0) < MAX_TITLE_ATTEMPTS &&
  (record.titleLeaseUntil ?? 0) <= now &&
  ((record.titleRetryAt ?? 0) <= now ||
    mayResetTitleBackoff(record, now, retryKey)) &&
  (record.text !== null || record.transcript !== undefined);

export type TitleGenerationError =
  | AiError.AiError
  | InvalidCaptureTitle
  | Cause.TimeoutError
  | CaptureError;

type TitleOperationError = TitleGenerationError | CallFailed | TransferFailed;

const isRejectedAnswer = (cause: Cause.Cause<TitleOperationError>) => {
  if (Cause.hasDies(cause) || Cause.hasInterrupts(cause)) {
    return false;
  }
  const error = Option.getOrUndefined(Cause.findErrorOption(cause));
  return (
    (error instanceof InvalidCaptureTitle &&
      error.reason === "invalid_output") ||
    (AiError.isAiError(error) &&
      (error.reason instanceof AiError.InvalidOutputError ||
        error.reason instanceof AiError.StructuredOutputError))
  );
};

const clearTitleLease = (record: CaptureRecord) => {
  const { titleLeaseUntil: _lease, ...withoutLease } = record;
  return withoutLease;
};

const failTitleAttempt = (
  reserved: CaptureRecord,
  cause: Cause.Cause<TitleOperationError>,
  retryKey: string | undefined,
  resetBackoff: boolean
): Effect.Effect<void, never, IIIWorker> =>
  Effect.gen(function* persistFailure() {
    const next = clearTitleLease(reserved);
    const now = yield* Clock.currentTimeMillis;
    const previousFailures = resetBackoff ? 0 : (reserved.titleFailures ?? 0);
    const failures = previousFailures + 1;
    const delay = Math.min(
      TITLE_BACKOFF_MS * 2 ** (failures - 1),
      TITLE_MAX_BACKOFF_MS
    );
    const retrySettings =
      retryKey === undefined ? {} : { titleRetryKey: retryKey };
    const failed = isRejectedAnswer(cause)
      ? {
          ...next,
          ...retrySettings,
          titleAttempts: (reserved.titleAttempts ?? 0) + 1,
          titleFailures: 0,
          titleRetryAt: 0,
        }
      : {
          ...next,
          ...retrySettings,
          titleFailures: failures,
          titleRetryAt: now + delay,
        };
    yield* updateTitle(reserved, failed).pipe(
      Effect.asVoid,
      Effect.catchCause(() =>
        Effect.logWarning("Could not record a capture title failure.")
      )
    );
  });

export const titleOne = <R, REnabled>(
  record: CaptureRecord,
  generate: (context: string) => Effect.Effect<string, TitleGenerationError, R>,
  isEnabled: () => Effect.Effect<boolean, never, REnabled> = () =>
    Effect.succeed(true),
  retryKey?: string
) =>
  Effect.gen(function* titleOneCapture() {
    if (!needsTitle(record, yield* Clock.currentTimeMillis, retryKey)) {
      return;
    }
    const bucket = yield* StoreBucket;
    const sampled = yield* withSample(bucket, record);
    const indexed = sampled.record;
    const context = yield* titleContext(bucket, indexed, sampled.sample);
    if (!context.trim() || !(yield* isEnabled())) {
      return;
    }

    // Only the worker that wins this reservation can call the router.
    const now = yield* Clock.currentTimeMillis;
    const resetBackoff = mayResetTitleBackoff(indexed, now, retryKey);
    const reserved = resetBackoff
      ? {
          ...indexed,
          titleSettingsResetAt: now,
          titleLeaseUntil: now + TITLE_LEASE_MS,
        }
      : { ...indexed, titleLeaseUntil: now + TITLE_LEASE_MS };
    if (!(yield* updateTitle(indexed, reserved))) {
      return;
    }
    if (!(yield* isEnabled())) {
      yield* updateTitle(reserved, indexed).pipe(
        Effect.asVoid,
        Effect.catch(() =>
          Effect.logWarning("Could not release a disabled capture title lease.")
        )
      );
      return;
    }

    yield* Effect.gen(function* titleAndPersist() {
      const generated = yield* generate(context);
      const title = yield* putDerived(
        bucket,
        `${record.id}/${randomUUID()}`,
        "title",
        generated
      );
      const withoutLease = clearTitleLease(reserved);
      const {
        titleRetryAt: _retryAt,
        titleRetryKey: _retryKey,
        titleFailures: _failures,
        ...withoutRetry
      } = withoutLease;
      if (
        !(yield* updateTitle(reserved, {
          ...withoutRetry,
          title,
        }))
      ) {
        yield* removeObject(bucket, title.key).pipe(
          Effect.catch(() =>
            Effect.logWarning("Could not remove an unused title.")
          )
        );
      }
    }).pipe(
      Effect.catchCause((cause) =>
        failTitleAttempt(reserved, cause, retryKey, resetBackoff)
      )
    );
  });
