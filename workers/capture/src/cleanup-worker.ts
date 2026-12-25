// Cleans transcripts up in the background, one at a time. The transcript is shown as it was heard
// until then, and what was heard is kept beside the cleaned text. A record waits for this as long
// as it has `cleanup`; each try is written down before it starts, so a crash can't repeat forever.
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import {
  Clock,
  DateTime,
  Duration,
  Effect,
  Layer,
  Option,
  Queue,
  Result,
  Schema,
  Stream,
} from "effect";
import * as AiError from "effect/ai/AiError";

import { cleanUp } from "./cleanup.ts";
import { WakeCleanup } from "./enrichment.ts";
import { putDerived, readText } from "./history.ts";
import { settings } from "./settings.ts";
import { removeObject } from "./store-objects.ts";
import type { CaptureRecord, ObjectRef } from "./store-record.ts";
import { enrich, getRef, listRefs } from "./store-state.ts";
import { StoreBucket } from "./store.ts";
import { TimedWords } from "./words.ts";

/** Tries over about three days: an outage passes, a model that never works doesn't. */
const MAX_TRIES = 8;
const FIRST_WAIT_MS = 5 * 60_000;
const LAST_WAIT_MS = 24 * 60 * 60_000;
/** How long to wait for a usage limit when nobody says when it resets. */
const LIMIT_WAIT_MS = 60 * 60_000;
/** The longest window of a usage limit is a week. A later reset is a mistake. */
const LONGEST_LIMIT_MS = 8 * 24 * 60 * 60_000;

const drop = (bucket: string, ref: ObjectRef | undefined) =>
  ref === undefined
    ? Effect.void
    : removeObject(bucket, ref.key).pipe(
        Effect.catch(() =>
          Effect.logWarning("Could not remove an unused transcript file.")
        )
      );

const withoutJob = ({ cleanup: _job, ...record }: CaptureRecord) => record;

/** Write `change` onto the record while its transcript is still the one that was cleaned. */
const update = (
  id: string,
  transcript: string,
  change: (record: CaptureRecord) => CaptureRecord | undefined
) =>
  Effect.gen(function* updateRecord() {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const current = Option.getOrUndefined(yield* getRef(id));
      if (current?.transcript?.key !== transcript) {
        return false;
      }
      const next = change(current);
      if (next === undefined) {
        return false;
      }
      if (yield* enrich(current, next)) {
        return true;
      }
    }
    return false;
  });

/** Whether the person still wants this model to clean up. Asked before every request to it. */
const stillWants = (model: string) =>
  settings.get.pipe(Effect.map(({ cleanupModel }) => cleanupModel === model));

/** The model's usage limit is used up until `ends`. */
class LimitReached extends Schema.TaggedError<LimitReached>()("LimitReached", {
  ends: Schema.Finite,
}) {}

interface Failure {
  readonly _tag: string;
}

/** When a used-up limit may be over; undefined for any other failure. */
const limitEnds = (error: Failure, now: number) => {
  if (!AiError.isAiError(error)) {
    return;
  }
  const { reason } = error;
  let ends: number;
  if (reason instanceof AiError.QuotaExhaustedError && reason.resetAt) {
    ends = DateTime.toEpochMillis(reason.resetAt);
  } else if (reason instanceof AiError.RateLimitError && reason.retryAfter) {
    ends = now + Duration.toMillis(reason.retryAfter);
  } else if (
    reason instanceof AiError.QuotaExhaustedError ||
    reason instanceof AiError.RateLimitError
  ) {
    ends = now + LIMIT_WAIT_MS;
  } else {
    return;
  }
  // A reset that is already over must not ask again and again.
  return Math.min(
    Math.max(Math.ceil(ends), now + FIRST_WAIT_MS),
    now + LONGEST_LIMIT_MS
  );
};

/** The kind of a failure, for the log: its message could repeat what was sent. */
const kindOf = (error: Failure) =>
  AiError.isAiError(error) ? error.reason._tag : error._tag;

type Job = NonNullable<CaptureRecord["cleanup"]>;

/** Puts `to` in place of `from`, unless another worker has changed the job since. */
const setJob = (id: string, transcript: string, from: Job, to: Job) =>
  update(id, transcript, (current) =>
    isDeepStrictEqual(current.cleanup, from)
      ? { ...current, cleanup: to }
      : undefined
  );

/** Leaves a transcript as heard until the limit is over, without asking the model. */
const waitForLimit = (
  { cleanup, id, transcript }: CaptureRecord,
  model: string,
  nextAt: number
) =>
  cleanup === undefined || transcript === undefined
    ? Effect.succeed(false)
    : setJob(id, transcript.key, cleanup, {
        failures: cleanup.failures,
        limited: model,
        nextAt,
      });

const cleanOne = (record: CaptureRecord, model: string, instructions: string) =>
  Effect.gen(function* cleanRecord() {
    const { cleanup, id, transcript } = record;
    if (cleanup === undefined || transcript === undefined) {
      return;
    }
    if (cleanup.failures >= MAX_TRIES) {
      yield* update(id, transcript.key, withoutJob);
      return;
    }
    const now = yield* Clock.currentTimeMillis;
    const wait = Math.min(FIRST_WAIT_MS * 3 ** cleanup.failures, LAST_WAIT_MS);
    const taken = { failures: cleanup.failures + 1, nextAt: now + wait };
    if (!(yield* setJob(id, transcript.key, cleanup, taken))) {
      return;
    }
    const bucket = yield* StoreBucket;
    const heard = yield* readText(bucket, transcript);
    const times =
      record.words === undefined
        ? []
        : yield* Schema.decodeUnknownEffect(TimedWords)(
            yield* readText(bucket, record.words)
          );
    let asked = 0;
    const mayAsk = stillWants(model).pipe(
      Effect.tap((wanted) =>
        Effect.sync(() => {
          asked += wanted ? 1 : 0;
        })
      )
    );
    const answer = yield* Effect.result(
      cleanUp(model, instructions, heard, times, mayAsk)
    );
    if (Result.isFailure(answer)) {
      const ends = limitEnds(answer.failure, yield* Clock.currentTimeMillis);
      if (ends === undefined) {
        return yield* Effect.fail(answer.failure);
      }
      // A long transcript that uses the limit up by itself must not do so for ever.
      const { failures } = asked > 1 ? taken : cleanup;
      yield* setJob(id, transcript.key, taken, {
        failures,
        limited: model,
        nextAt: ends,
      });
      return yield* new LimitReached({ ends });
    }
    const cleaned = answer.success;
    if (cleaned === undefined) {
      // Switched off or to another model on the way: nothing failed, so the try goes back.
      yield* setJob(id, transcript.key, taken, cleanup);
      return;
    }
    if (cleaned.text === heard) {
      yield* update(id, transcript.key, withoutJob);
      return;
    }
    // Each try owns its files. Another one with the same answer must never share them, since a
    // try that loses removes what it wrote.
    const owner = `${id}/${randomUUID()}`;
    const text = yield* putDerived(bucket, owner, "transcript", cleaned.text);
    const words =
      cleaned.words.length === 0
        ? undefined
        : yield* putDerived(
            bucket,
            owner,
            "words",
            JSON.stringify(cleaned.words)
          );
    const kept = yield* update(id, transcript.key, (current) => {
      const { words: _heardWords, ...rest } = withoutJob(current);
      const next = { ...rest, heard: transcript, transcript: text };
      return words === undefined ? next : { ...next, words };
    });
    yield* kept
      ? drop(bucket, record.words)
      : drop(bucket, text).pipe(Effect.andThen(drop(bucket, words)));
  });

export const fillCleanups = Effect.gen(function* cleanWaiting() {
  const now = yield* Clock.currentTimeMillis;
  const { cleanupModel: chosen } = yield* settings.get;
  const waiting = (yield* listRefs)
    .filter(
      ({ cleanup }) =>
        cleanup !== undefined &&
        (cleanup.nextAt <= now ||
          // Another model has a limit of its own.
          (cleanup.limited !== undefined && cleanup.limited !== chosen))
    )
    // One that keeps failing never holds up the others.
    .toSorted(
      (a, b) =>
        (a.cleanup?.failures ?? 0) - (b.cleanup?.failures ?? 0) ||
        b.createdAt - a.createdAt
    );
  /** When the limit ends, for each model that said so just now. */
  const limits = new Map<string, number>();
  for (const record of waiting) {
    // Read for each one, so that switching it off stops the next request.
    const { cleanupInstructions, cleanupModel } = yield* settings.get;
    if (cleanupModel.trim() === "") {
      return;
    }
    const known = limits.get(cleanupModel);
    yield* Effect.gen(function* cleanOrWait() {
      // A model that just refused one would refuse the others too.
      yield* known === undefined
        ? cleanOne(record, cleanupModel, cleanupInstructions)
        : waitForLimit(record, cleanupModel, known);
    }).pipe(
      Effect.catch((error) => {
        if (!(error instanceof LimitReached)) {
          return Effect.logWarning(
            "A transcript's clean-up is still pending."
          ).pipe(Effect.annotateLogs({ reason: kindOf(error) }));
        }
        limits.set(cleanupModel, error.ends);
        return Effect.logWarning(
          "Clean-up waits for the model's usage limit."
        ).pipe(
          Effect.annotateLogs({ until: new Date(error.ends).toISOString() })
        );
      })
    );
  }
});

export const cleanupWorker = Layer.effect(
  WakeCleanup,
  Effect.gen(function* startCleanup() {
    const queue = yield* Queue.dropping<boolean>(1);
    const wake = Queue.offer(queue, true).pipe(Effect.asVoid);
    yield* wake;
    yield* settings.changes.pipe(
      Stream.runForEach(() => wake),
      Effect.forkScoped
    );
    yield* Queue.take(queue).pipe(
      Effect.timeoutOption("5 minutes"),
      Effect.andThen(
        fillCleanups.pipe(
          Effect.catchCause(() =>
            Effect.logWarning("Could not finish cleaning up transcripts.")
          )
        )
      ),
      Effect.forever,
      Effect.forkScoped
    );
    return wake;
  })
);
