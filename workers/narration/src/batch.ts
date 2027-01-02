// narration::batch: checks the clips, resolves the voice, names the job and joins or starts it.
import { Duration, Effect, Option } from "effect";
import type { Types } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { jobOf, pageOf } from "./answers.ts";
import type { Ended } from "./answers.ts";
import { Batches, joinable } from "./batches.ts";
import type { Running } from "./batches.ts";
import { batch, NarrationRefused } from "./contracts.ts";
import type { WorkingSchema } from "./contracts.ts";
import { bucketReady, filesThere, remembered } from "./kept.ts";
import { settings } from "./settings.ts";
import { resolve } from "./voices.ts";
import { wordsOf } from "./words.ts";

const refuse = (reason: NarrationRefused["reason"], message: string) =>
  Effect.fail(new NarrationRefused({ message, reason }));

const checkClips = (
  clips: readonly { readonly id: string; readonly text: string }[],
  most: number
) => {
  if (clips.length === 0) {
    return refuse("bad_input", "clips is empty");
  }
  if (clips.length > most) {
    return refuse(
      "bad_input",
      `${clips.length} clips; a batch may have ${most} (setting maxClips)`
    );
  }
  const seen = new Set<string>();
  for (const clip of clips) {
    // Ids that differ only in case would be one file in a bucket on a case-insensitive disk.
    const id = clip.id.toLowerCase();
    if (seen.has(id)) {
      return refuse(
        "bad_input",
        `the clip id ${clip.id} is given twice (ids are compared in any case)`
      );
    }
    seen.add(id);
    if (wordsOf(clip.text).length === 0) {
      return refuse("bad_input", `the clip ${clip.id} has no words`);
    }
  }
  return Effect.void;
};

/**
 * Whether a done batch in memory names files no longer in storage (another render replaced it,
 * or they were removed): it is then not handed out, and state's answer stands instead.
 */
const filesGoneFrom = (running: Running) =>
  running.ended?.status === "done"
    ? filesThere(running.ended).pipe(Effect.map((there) => !there))
    : Effect.succeed(false);

/** Preset, voice, model and language as names: trimmed, the voice worker's way; a blank one refused. */
interface Names {
  preset?: string;
  voice?: string;
  model?: string;
  language?: string;
}

const namesOf = (input: Readonly<Names>) => {
  const names: Names = {};
  for (const field of ["preset", "voice", "model", "language"] as const) {
    const given = input[field];
    if (given !== undefined) {
      const trimmed = given.trim();
      if (trimmed === "") {
        return refuse("bad_input", `${field} is blank`);
      }
      names[field] = trimmed;
    }
  }
  return Effect.succeed(names);
};

export const batchLive = implement(batch, (input) =>
  Effect.gen(function* batchHandler() {
    const log = yield* EvlogLogger;
    const batches = yield* Batches;
    const current = yield* settings.get;
    const wait = Duration.seconds(input.wait_seconds ?? current.waitSeconds);

    const answer = (running: Running, joined: boolean) =>
      batches.await(running, wait).pipe(
        Effect.map((ended): Ended | typeof WorkingSchema.Type => {
          if (Option.isSome(ended)) {
            return ended.value;
          }
          const working: Types.Mutable<typeof WorkingSchema.Type> = {
            done: running.tally.done,
            job: running.job,
            status: "working",
            total: running.total,
          };
          if (running.usedDefaultLanguage) {
            working.used_default_language = true;
          }
          return working;
        }),
        Effect.tap((told) =>
          Effect.sync(() => {
            log.set({
              narration: { job: running.job, joined, status: told.status },
            });
          })
        )
      );

    if (input.clips === undefined) {
      if (input.job === undefined) {
        return yield* refuse("bad_input", "give clips, or job to join");
      }
      log.set({ narration: { job: input.job } });
      const running = yield* batches.find(input.job);
      if (Option.isSome(running) && !(yield* filesGoneFrom(running.value))) {
        return yield* answer(running.value, true);
      }
      // The newest answer kept for it, done or failed.
      const kept = yield* remembered(input.job, "latest");
      if (Option.isSome(kept)) {
        log.set({ narration: { remembered: true, status: kept.value.status } });
        return kept.value;
      }
      return yield* refuse(
        "unknown_job",
        `no batch ${input.job} is under way or kept; send its clips again`
      );
    }

    yield* checkClips(input.clips, current.maxClips);
    const asked = yield* namesOf(input);
    const resolution = yield* resolve(asked);
    const request = {
      bucket: current.bucket,
      clips: input.clips,
      concurrency: current.concurrency,
      speakSeconds: current.speakTimeoutSeconds,
      format: input.format ?? "mp3",
      language: asked.language,
      preset: resolution.preset,
      resolution,
      words: input.words ?? true,
    };
    const job = jobOf(request);
    log.set({
      narration: {
        clips: input.clips.length,
        job,
        preset: resolution.preset,
        voices: resolution.chain.length,
      },
    });
    if (input.job !== undefined && input.job !== job) {
      return yield* refuse(
        "bad_input",
        `job ${input.job} is not the batch these clips name (${job})`
      );
    }
    const running = yield* batches.find(job);
    if (Option.isSome(running)) {
      // A done answer in memory is joined only while its files are all there.
      const filesGone = yield* filesGoneFrom(running.value);
      if (!filesGone && joinable(running.value, input.fresh === true)) {
        return yield* answer(running.value, true);
      }
      yield* batches.evict(running.value);
    }
    // A failure nobody heard is told first, then the kept done answer; fresh renders again unless
    // what is kept was never told: its render was billed.
    const kept = yield* remembered(job, "for-clips");
    if (Option.isSome(kept) && (input.fresh !== true || !kept.value.cached)) {
      log.set({ narration: { remembered: true, status: kept.value.status } });
      return kept.value;
    }
    yield* bucketReady(request.bucket, job);
    const started = yield* batches.start(
      { ...request, job },
      Duration.minutes(current.timeoutMinutes),
      input.fresh === true
    );
    return yield* answer(started, false);
  }).pipe(Effect.map((answer) => pageOf(answer, input)))
);
