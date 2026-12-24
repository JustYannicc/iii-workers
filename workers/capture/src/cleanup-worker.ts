// Cleans transcripts up in the background, one at a time. The transcript is shown as it was heard
// until then, and what was heard is kept beside the cleaned text. A record waits for this as long
// as it has `cleanup`; each try is written down before it starts, so a crash can't repeat forever.
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import { Clock, Effect, Layer, Option, Queue, Schema, Stream } from "effect";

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

/** Whether the person still wants transcripts cleaned. Asked before every request to the model. */
const stillOn = settings.get.pipe(
  Effect.map(({ cleanupModel }) => cleanupModel.trim() !== "")
);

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
    const reserved = yield* update(id, transcript.key, (current) =>
      // Another worker may have taken this try since the list was read.
      isDeepStrictEqual(current.cleanup, cleanup)
        ? {
            ...current,
            cleanup: { failures: cleanup.failures + 1, nextAt: now + wait },
          }
        : undefined
    );
    if (!reserved) {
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
    const cleaned = yield* cleanUp(model, instructions, heard, times, stillOn);
    if (cleaned === undefined) {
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
  const waiting = (yield* listRefs)
    .filter(({ cleanup }) => cleanup !== undefined && cleanup.nextAt <= now)
    .toSorted((a, b) => b.createdAt - a.createdAt);
  for (const record of waiting) {
    // Read for each one, so that switching it off stops the next request.
    const { cleanupInstructions, cleanupModel } = yield* settings.get;
    if (cleanupModel.trim() === "") {
      return;
    }
    yield* cleanOne(record, cleanupModel, cleanupInstructions).pipe(
      Effect.catch(() =>
        Effect.logWarning("A transcript's clean-up is still pending.")
      )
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
