// Rendering a batch: every clip in one voice, a few at once. When a clip fails, the clips not
// yet started are not started, and the batch moves to the chain's next voice as a whole (or
// stops, when the preset says fail): a batch never mixes voices. Entries a device renders
// (`where: device`) are skipped, as the voice worker skips them. A clip the router gave no length
// for is not kept, and every call the router answered counts as billed, kept or not.
//
// What was billed and what was stored is written to a tally the caller owns, as it happens, so
// a batch ended from outside (its time ran out, the worker stopped) still says what it cost and
// leaves no files behind.
import { Buffer } from "node:buffer";

import { Duration, Effect } from "effect";
import type { Types } from "effect";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { deleteObject, putObject } from "iii-effect-adapters/storage";

import { MAX_CLIP_BYTES, routerSpeak } from "./callees.ts";
import type { SpeakRequest } from "./callees.ts";
import type { Attempt, ClipFailure, Reason } from "./contracts.ts";
import { extensionOf } from "./extension.ts";
import { answeredAnyway, reasonOf } from "./reasons.ts";
import { attemptOf } from "./tally.ts";
import type { ClipOutcome, Kept, Tally } from "./tally.ts";
import type { Entry, Resolution } from "./voices.ts";
import { checkWords, withTag } from "./words.ts";

/** How long one clip's file may take to reach storage: 10 MiB at worst. */
const PUT_TIMEOUT = "120 seconds";

export interface BatchRequest {
  readonly job: string;
  readonly bucket: string;
  readonly clips: readonly { readonly id: string; readonly text: string }[];
  readonly resolution: Resolution;
  readonly format: string;
  readonly language: string | undefined;
  readonly words: boolean;
  readonly concurrency: number;
  /** How long one clip may take at the router. */
  readonly speakSeconds: number;
}

/** What a batch came to, before anyone is told: its clips without `cached`, or its failures. */
export type Outcome =
  | {
      readonly status: "done";
      readonly attempts: readonly Attempt[];
      readonly clips: readonly Kept[];
      readonly fell_back: boolean;
    }
  | {
      readonly status: "failed";
      readonly attempts: readonly Attempt[];
      readonly failed: readonly ClipFailure[];
      readonly message: string;
    };

const failure = (id: string, reason: Reason, message: string): ClipFailure => ({
  id,
  message: message.slice(0, 400),
  reason,
});

/** What the router is asked for one clip in one voice. */
const speakRequest = (
  request: BatchRequest,
  entry: Entry,
  text: string,
  tagged: boolean
): SpeakRequest => {
  const payload: Types.Mutable<SpeakRequest> = {
    format: request.format,
    // Only the preset's first voice reads its tag; a fallback voice reads the text without it.
    text: tagged ? withTag(text, request.resolution.tag) : text,
    words: request.words,
  };
  if (entry.model !== "") {
    payload.model = entry.model;
  }
  if (entry.voice !== undefined) {
    payload.voice = entry.voice;
  }
  if (entry.settings !== undefined) {
    payload.settings = entry.settings;
  }
  if (request.language !== undefined) {
    payload.language = request.language;
  }
  return payload;
};

const storageFailure = (code: string, message: string) =>
  code === "function_not_found"
    ? "iii's storage worker is not on this engine (iii call compose::add worker=storage)"
    : `storage answered ${code}: ${message}`;

const renderClip = (
  request: BatchRequest,
  entry: Entry,
  clip: { readonly id: string; readonly text: string },
  tally: Tally,
  tagged: boolean,
  place: string
): Effect.Effect<ClipOutcome, never, IIIWorker> =>
  Effect.gen(function* renderOne() {
    // Counted when sent: a call cut short is still billed by the provider that got it.
    if (tally.current !== undefined) {
      tally.current.sent += 1;
    }
    const spoken = yield* Effect.result(
      call(routerSpeak, speakRequest(request, entry, clip.text, tagged), {
        timeout: Duration.seconds(request.speakSeconds),
      })
    );
    if (spoken._tag === "Failure") {
      const { code, message } = spoken.failure;
      return {
        failure: failure(
          clip.id,
          reasonOf(spoken.failure),
          `${code}: ${message}`
        ),
        id: clip.id,
        // A provider that answered was billed, even when its answer could not be used.
        spoke: answeredAnyway(spoken.failure),
      };
    }
    const answer = spoken.success;
    const outcome: Types.Mutable<ClipOutcome> = {
      id: clip.id,
      provider: answer.provider,
      spoke: true,
    };
    const charged = answer.characters_billed ?? undefined;
    if (charged !== undefined) {
      outcome.charactersBilled = charged;
    }
    const bytes = Buffer.from(answer.audio_base64, "base64");
    if (bytes.length > MAX_CLIP_BYTES) {
      outcome.failure = failure(
        clip.id,
        "too_large",
        `the clip's audio is ${bytes.length} bytes; one clip may be 10 MiB`
      );
      return outcome;
    }
    // The router reads 0 from a file whose header claims no sound.
    const seconds = answer.duration_secs ?? 0;
    if (seconds <= 0) {
      outcome.failure = failure(
        clip.id,
        "unmeasurable",
        `the router gave no length for audio of type ${answer.mime}`
      );
      return outcome;
    }
    const object = {
      bucket: request.bucket,
      key: `${request.job}/${place}/${clip.id}.${extensionOf(answer.mime)}`,
    };
    // Counted before it is sent: a put that fails without an answer may still have landed.
    tally.stored.add(object.key);
    // Not cut off midway: an abandoned put still lands, after any delete. A batch ended from
    // outside waits for it, so its cleanup comes after.
    const stored = yield* Effect.result(
      call(
        putObject,
        {
          body_base64: answer.audio_base64,
          bucket: object.bucket,
          content_type: answer.mime,
          key: object.key,
        },
        { timeout: PUT_TIMEOUT }
      )
    ).pipe(Effect.uninterruptible);
    if (stored._tag === "Failure") {
      const { code, message } = stored.failure;
      if (code === "TIMEOUT") {
        // It may land yet: deleted once more, later.
        tally.unsure.add(object.key);
      }
      outcome.failure = failure(
        clip.id,
        "storage",
        storageFailure(code, message)
      );
      return outcome;
    }
    const kept: Types.Mutable<Kept> = {
      duration_secs: seconds,
      id: clip.id,
      mime: answer.mime,
      model: answer.model,
      object,
      provider: answer.provider,
      voice: answer.voice ?? entry.voice ?? "",
    };
    if (charged !== undefined) {
      kept.characters_billed = charged;
    }
    if (request.words) {
      const words = checkWords(clip.text, answer.words ?? undefined, seconds);
      if (words.ok) {
        kept.words = words.words;
      } else {
        kept.words_note = words.why;
      }
    }
    outcome.kept = kept;
    return outcome;
  });

/** Deletes files the batch left behind; a delete that fails is said, never the batch's. */
export const forget = (bucket: string, keys: readonly string[], tally: Tally) =>
  Effect.forEach(
    keys,
    (key) =>
      call(deleteObject, { bucket, key }).pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            tally.stored.delete(key);
          })
        ),
        Effect.catchTag("CallFailed", ({ code }) =>
          Effect.logWarning(`a left-behind clip was not deleted: ${code}`)
        )
      ),
    { concurrency: 4, discard: true }
  );

/** One voice over the whole batch, a few clips at once; a failure starts no more clips. */
const tryVoice = (
  request: BatchRequest,
  entry: Entry,
  tally: Tally,
  tagged: boolean,
  place: string
) =>
  Effect.gen(function* oneVoice() {
    const outcomes: ClipOutcome[] = [];
    tally.current = { entry, outcomes, sent: 0 };
    tally.done = 0;
    let stopped = false;
    yield* Effect.forEach(
      request.clips,
      (clip) =>
        stopped
          ? Effect.void
          : renderClip(request, entry, clip, tally, tagged, place).pipe(
              Effect.tap((outcome) =>
                Effect.sync(() => {
                  outcomes.push(outcome);
                  if (outcome.failure === undefined) {
                    tally.done += 1;
                  } else {
                    stopped = true;
                  }
                })
              )
            ),
      { concurrency: request.concurrency, discard: true }
    );
    tally.attempts.push(attemptOf(entry, outcomes));
    tally.current = undefined;
    // Back in input order: clips finish in any order.
    const order = new Map(request.clips.map((clip, index) => [clip.id, index]));
    return outcomes.toSorted(
      (a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0)
    );
  });

const failedMessage = (
  fallback: "chain" | "fail",
  tried: number,
  skipped: number
) => {
  if (tried === 0) {
    return `The preset has no voice the engine renders: all ${skipped} are a device's (where: device).`;
  }
  return fallback === "fail" && tried === 1
    ? "The voice failed and the batch does not fall back: nothing was kept."
    : `Every voice tried (${tried}) failed: nothing was kept.`;
};

/** Renders the batch down the chain, as the resolution says, writing to `tally` as it goes. */
export const render = (
  request: BatchRequest,
  tally: Tally,
  renderId: string
): Effect.Effect<Outcome, never, IIIWorker> =>
  Effect.gen(function* renderBatch() {
    const { chain, fallback } = request.resolution;
    const engine = chain.filter((entry) => entry.where !== "device");
    for (const [index, entry] of engine.entries()) {
      // Each voice tried writes under a folder of its own, so no two attempts share a file.
      const ran = yield* tryVoice(
        request,
        entry,
        tally,
        index === 0,
        `${renderId}-${index}`
      );
      const kept = ran.flatMap((outcome) =>
        outcome.kept === undefined ? [] : [outcome.kept]
      );
      // Done: the files of voices it left are deleted by the caller, outside the time limit, so a
      // finished batch is never cut short while it tidies up.
      if (kept.length === request.clips.length) {
        return {
          attempts: tally.attempts,
          clips: kept,
          // An earlier voice was tried and failed.
          fell_back: tally.attempts.length > 1,
          status: "done",
        };
      }
      // Another voice cannot mend storage: a failure that was storage's ends the chain.
      const storageFailed =
        tally.attempts
          .at(-1)
          ?.failed.some((clip) => clip.reason === "storage") ?? false;
      if (fallback === "fail" || storageFailed) {
        break;
      }
    }
    yield* forget(request.bucket, [...tally.stored], tally);
    return {
      attempts: tally.attempts,
      // Every clip is named, a preset with no voice the engine renders included.
      failed:
        tally.attempts.at(-1)?.failed ??
        request.clips.map((clip) => ({
          id: clip.id,
          message: failedMessage(fallback, 0, chain.length - engine.length),
          reason: "provider_down" as const,
        })),
      message: failedMessage(
        fallback,
        tally.attempts.length,
        chain.length - engine.length
      ),
      status: "failed",
    };
  });
