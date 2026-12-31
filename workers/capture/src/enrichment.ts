import { randomUUID } from "node:crypto";

import { Clock, Context, DateTime, Effect, Option } from "effect";
import * as AiError from "effect/ai/AiError";
import * as Cause from "effect/Cause";
import type { CallFailed, IIIWorker } from "iii-effect";

import { CaptureError } from "./contracts.ts";
import {
  isOwnTitle,
  putDerived,
  readText,
  titleContext,
  withSample,
} from "./history.ts";
import { savePolicy } from "./settings.ts";
import { removeObject } from "./store-objects.ts";
import type { TransferFailed } from "./store-objects.ts";
import type { CaptureRecord } from "./store-record.ts";
import { enrich, updateTitle, getRef } from "./store-state.ts";
import { StoreBucket } from "./store.ts";
import { mayHoldSecret } from "./title-privacy.ts";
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

// A note is sent to the model twice at most. Each request is counted before it goes out, so one
// that was cut short by a crash or a restart counts too. Without a title, the note's first words
// stand in for one wherever it is shown (`displayTitle`).
export const MAX_TITLE_ATTEMPTS = 2;
// A request no model answered gives its attempt back, this many times.
export const MAX_TITLE_FAILURES = 8;
const TITLE_LEASE_MS = 60_000;
const TITLE_BACKOFF_MS = 15 * 60_000;
const TITLE_MAX_BACKOFF_MS = 24 * 60 * 60_000;
/** The longest window of a usage limit is a week. A later reset is a mistake. */
const LONGEST_LIMIT_MS = 8 * 24 * 60 * 60_000;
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

/** Whether the request surely got no answer: the model was away, at its limit or signed out. */
const wasUnanswered = (cause: Cause.Cause<TitleOperationError>) => {
  if (Cause.hasDies(cause) || Cause.hasInterrupts(cause)) {
    return false;
  }
  const error = Option.getOrUndefined(Cause.findErrorOption(cause));
  return (
    AiError.isAiError(error) &&
    (error.reason instanceof AiError.AuthenticationError ||
      error.reason instanceof AiError.InternalProviderError ||
      error.reason instanceof AiError.NetworkError ||
      error.reason instanceof AiError.QuotaExhaustedError ||
      error.reason instanceof AiError.RateLimitError)
  );
};

/** How long the model's usage limit still lasts, when the provider says so. */
const limitLasts = (cause: Cause.Cause<TitleOperationError>, now: number) => {
  const error = Option.getOrUndefined(Cause.findErrorOption(cause));
  return AiError.isAiError(error) &&
    error.reason instanceof AiError.QuotaExhaustedError &&
    error.reason.resetAt
    ? Math.min(
        Math.ceil(DateTime.toEpochMillis(error.reason.resetAt)) - now,
        LONGEST_LIMIT_MS
      )
    : 0;
};

const isRejectedAnswer = (cause: Cause.Cause<TitleOperationError>) => {
  const error = Option.getOrUndefined(Cause.findErrorOption(cause));
  return (
    error instanceof InvalidCaptureTitle ||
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
    const delay = Math.max(
      Math.min(TITLE_BACKOFF_MS * 2 ** (failures - 1), TITLE_MAX_BACKOFF_MS),
      limitLasts(cause, now)
    );
    const retrySettings =
      retryKey === undefined ? {} : { titleRetryKey: retryKey };
    let titleAttempts = reserved.titleAttempts ?? MAX_TITLE_ATTEMPTS;
    if (wasUnanswered(cause)) {
      titleAttempts =
        failures < MAX_TITLE_FAILURES ? titleAttempts - 1 : MAX_TITLE_ATTEMPTS;
    }
    const failed = {
      ...next,
      ...retrySettings,
      titleAttempts,
      // The second try at a usable answer needs no wait.
      ...(isRejectedAnswer(cause)
        ? { titleFailures: previousFailures, titleRetryAt: 0 }
        : { titleFailures: failures, titleRetryAt: now + delay }),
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
    const { context, read } = yield* titleContext(
      bucket,
      indexed,
      sampled.sample
    );
    if (!context.trim() || !(yield* isEnabled())) {
      return;
    }

    if (isOwnTitle(context) || mayHoldSecret(read)) {
      // Its first words stay its title, and no later pass reads it again.
      yield* updateTitle(indexed, {
        ...indexed,
        titleAttempts: MAX_TITLE_ATTEMPTS,
      });
      return;
    }

    // Only the worker that wins this reservation can call the router.
    const now = yield* Clock.currentTimeMillis;
    const resetBackoff = mayResetTitleBackoff(indexed, now, retryKey);
    const counted = {
      ...indexed,
      titleAttempts: (indexed.titleAttempts ?? 0) + 1,
      titleLeaseUntil: now + TITLE_LEASE_MS,
    };
    const reserved = resetBackoff
      ? { ...counted, titleSettingsResetAt: now }
      : counted;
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
