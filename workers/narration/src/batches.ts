// The batches under way and just ended. A batch runs in the worker's own scope, not in the call
// that asked for it: a caller that stops waiting leaves it running, and the next call with the
// same job (or the same input, which names the same job) joins it. Finished answers are kept in
// iii's state worker (kept.ts), which also decides who is told first.
import { randomUUID } from "node:crypto";

import {
  Context,
  Deferred,
  Duration,
  Effect,
  Exit,
  Layer,
  Option,
} from "effect";
import { set, withLogger } from "evlog/effect";
import { raise } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { cutShort, endedOf } from "./answers.ts";
import type { Ended, Started } from "./answers.ts";
import { onJob } from "./contracts.ts";
import type { JobEvent } from "./contracts.ts";
import { claimFirst, claimUnkept, keep, toldAgain } from "./kept.ts";
import type { Keeping } from "./kept.ts";
import { forget, render } from "./render.ts";
import type { Outcome } from "./render.ts";
import { newTally } from "./tally.ts";
import type { Tally } from "./tally.ts";

export interface Running {
  readonly job: string;
  /** Names this render of the job on narration::on-job. */
  readonly render: string;
  readonly total: number;
  readonly usedDefaultLanguage: boolean;
  readonly tally: Tally;
  /** Whether this process told the answer; state decides across processes, this when it cannot. */
  told: boolean;
  /** Whether this process already gave the first telling of an answer it could not keep. */
  firstGiven: boolean;
  /** What keeping the ended answer in state came to: unset while it runs. */
  keeping: Keeping | undefined;
  /** The bucket its files are in. */
  readonly bucket: string;
  /** The answer, once it ended. */
  ended: Ended | undefined;
  readonly finished: Deferred.Deferred<Ended>;
}

// A finished batch stays in memory this long, so a caller told "working" finds it without
// reading state; a failed one is forgotten sooner.
const LINGER = Duration.minutes(10);
const LINGER_FAILED = Duration.minutes(1);
/** How long after a batch ends a put that timed out is deleted once more. */
const AGAIN = Duration.minutes(2);
const STOPPED =
  "The narration worker stopped before this batch was done. Call again: it starts over.";

/**
 * Whether a call joins this batch rather than starting another: it is under way, it ended and
 * nobody heard it yet (its billing with it), or it is done and the call does not ask fresh.
 */
export const joinable = (running: Running, fresh: boolean) =>
  running.ended === undefined ||
  !running.told ||
  (running.ended.status === "done" && !fresh);

export class Batches extends Context.Service<
  Batches,
  {
    /** The batch under way or just ended for this job. */
    readonly find: (job: string) => Effect.Effect<Option.Option<Running>>;
    /** Lets go of a batch that has ended, so the next call starts over. */
    readonly evict: (running: Running) => Effect.Effect<void>;
    /** The batch for this request: the one under way, else a new one. */
    readonly start: (
      request: Started,
      limit: Duration.Duration,
      fresh: boolean
    ) => Effect.Effect<Running>;
    /** Its answer, if it ends within `wait`; told once without cached. */
    readonly await: (
      running: Running,
      wait: Duration.Duration
    ) => Effect.Effect<Option.Option<Ended>>;
  }
>()("narration/Batches") {}

export const batchesLive = Layer.effect(
  Batches,
  Effect.gen(function* makeBatches() {
    const scope = yield* Effect.scope;
    const context = yield* Effect.context<IIIWorker>();
    const known = new Map<string, Running>();
    const ask = <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
      Effect.provideContext(effect, context);

    const announce = (event: JobEvent) =>
      ask(raise(onJob, event)).pipe(
        Effect.asVoid,
        Effect.catchTag("CallFailed", ({ code }) =>
          Effect.logWarning(`${onJob.id} was not raised (${code})`)
        )
      );

    const finish = (running: Running, ended: Ended) =>
      Effect.gen(function* settle() {
        running.ended = ended;
        yield* Deferred.succeed(running.finished, ended);
      });

    /**
     * Puts that timed out may land after their file was deleted: the ones the batch does not keep
     * are deleted once more a while later, in the worker's own scope.
     */
    const deleteAgainLater = (bucket: string, tally: Tally) =>
      Effect.gen(function* later() {
        // What the batch kept is still in `stored`; the rest was deleted and may come back.
        const unsure = [...tally.unsure].filter(
          (key) => !tally.stored.has(key)
        );
        if (unsure.length > 0) {
          yield* Effect.forkIn(
            Effect.sleep(AGAIN).pipe(
              Effect.andThen(ask(forget(bucket, unsure, tally)))
            ),
            scope
          );
        }
      });

    /** Deletes the files of a kept answer this one replaced, but none of its own. */
    const forgetReplaced = (
      running: Running,
      ended: Ended,
      replaced: readonly string[]
    ) => {
      const own = new Set(
        ended.status === "done"
          ? ended.clips.map((clip) => clip.object.key)
          : []
      );
      return ask(
        forget(
          running.bucket,
          replaced.filter((key) => !own.has(key)),
          running.tally
        )
      );
    };

    /** Says how a batch ended: its own wide event, kept if done, waiters told, observers told. */
    const conclude = (
      request: Started,
      running: Running,
      ended: Ended,
      startedAt: number
    ) =>
      Effect.gen(function* concludeBatch() {
        // Never the text, the audio or a voice: counts, lengths, models and what was billed.
        yield* set({
          narration: {
            attempts: ended.attempts.map((attempt) => ({
              billed: attempt.characters_billed ?? null,
              failed: attempt.failed.length,
              model: attempt.model,
              provider: attempt.provider ?? null,
              rendered: attempt.rendered,
            })),
            characters: request.clips.reduce(
              (sum, clip) => sum + clip.text.length,
              0
            ),
            clips: running.total,
            fell_back: ended.status === "done" ? ended.fell_back : false,
            job: running.job,
            preset: request.preset,
            seconds: (Date.now() - startedAt) / 1000,
            status: ended.status,
          },
          outcome: ended.status === "done" ? "success" : "failure",
        });
        // A render that replaces a kept answer deletes its files once its own are kept.
        running.keeping = yield* ask(keep(running.job, running.render, ended));
        yield* forgetReplaced(running, ended, running.keeping.replaced);
        yield* finish(running, ended);
        yield* announce({
          clips: running.total,
          failed:
            ended.status === "failed"
              ? ended.failed.map((clip) => clip.id)
              : [],
          fell_back: ended.status === "done" ? ended.fell_back : false,
          job: running.job,
          preset: request.preset,
          render: running.render,
          status: ended.status,
        });
        // Said in one piece: a stop in the middle would leave waiters told and observers not.
      }).pipe(Effect.uninterruptible);

    const run = (
      request: Started,
      running: Running,
      limit: Duration.Duration
    ) => {
      const startedAt = Date.now();
      const { tally } = running;
      // What the render came to, once it did: a stop after that keeps it.
      let came: Outcome | undefined;
      return Effect.gen(function* runBatch() {
        yield* announce({
          clips: running.total,
          failed: [],
          fell_back: false,
          job: running.job,
          preset: request.preset,
          render: running.render,
          status: "working",
        });
        const outcome = yield* ask(
          render(request, tally, running.render.slice(0, 8))
        ).pipe(
          Effect.timeoutOrElse({
            duration: limit,
            orElse: () =>
              Effect.succeed(
                cutShort(
                  request,
                  tally,
                  `The batch ran past its time (${Duration.format(limit)}, setting timeoutMinutes): nothing was kept.`,
                  "timeout"
                )
              ),
          })
        );
        came = outcome;
        if (outcome.status === "failed") {
          // A batch cut short keeps nothing either.
          yield* ask(forget(request.bucket, [...tally.stored], tally));
        } else {
          // The files of voices it left, now that it is done and past its time limit.
          const keys = new Set(outcome.clips.map((clip) => clip.object.key));
          yield* ask(
            forget(
              request.bucket,
              [...tally.stored].filter((key) => !keys.has(key)),
              tally
            )
          );
        }
        yield* conclude(request, running, endedOf(request, outcome), startedAt);
        yield* deleteAgainLater(request.bucket, tally);
        return outcome.status === "done" ? LINGER : LINGER_FAILED;
      }).pipe(
        // Stopped before it could say how it ended (the worker is stopping): what it stored goes,
        // what it billed is said on its event and to waiters, observers hear that it ended.
        Effect.onExit((exit) => {
          if (Exit.isSuccess(exit) || Deferred.isDoneUnsafe(running.finished)) {
            return Effect.void;
          }
          // What it came to stands: a finished batch keeps its files, a failure its reasons;
          // a batch stopped before it came to anything was cut short.
          const ending = came ?? cutShort(request, tally, STOPPED, "failed");
          const own = new Set(
            ending.status === "done"
              ? ending.clips.map((clip) => clip.object.key)
              : []
          );
          return ask(
            forget(
              request.bucket,
              [...tally.stored].filter((key) => !own.has(key)),
              tally
            )
          ).pipe(
            Effect.andThen(
              conclude(request, running, endedOf(request, ending), startedAt)
            )
          );
        }),
        // An event of its own: the call that started it may have answered long before it ends.
        withLogger("narration.job"),
        Effect.flatMap(Effect.sleep),
        Effect.ensuring(
          Effect.sync(() => {
            if (known.get(running.job) === running) {
              known.delete(running.job);
            }
          })
        )
      );
    };

    /** An ended answer as this caller is told it: first, or again. */
    const tell = (running: Running, ended: Ended) =>
      Effect.gen(function* told() {
        const before = running.told;
        // Nothing yields between reading and setting it: in this process, one caller is first.
        running.told = true;
        // State decides across processes and restarts; this process decides what it could not keep.
        if (running.keeping?.kept === false) {
          // Its keeping failed or may land late: claimed through state wherever its record is.
          // A first telling this process gave stays the only one: a later claim only marks it told.
          const claimed = yield* ask(
            claimUnkept(
              running.job,
              running.render,
              ended,
              running.keeping,
              () => !before
            )
          );
          const first = claimed.first && !running.firstGiven;
          running.firstGiven ||= first;
          // Once this render's record is in state it replaced what was there: its files go.
          yield* forgetReplaced(running, ended, claimed.replaced);
          return first ? ended : toldAgain(ended);
        }
        const first = yield* ask(
          // It was kept: state alone decides. Another render's record there means it was replaced;
          // with one process per worker, only after this process told it (README).
          claimFirst(running.job, ended.status, running.render, () => false)
        );
        return first ? ended : toldAgain(ended);
      });

    return {
      await: (running, wait) =>
        Deferred.await(running.finished).pipe(
          Effect.timeoutOption(wait),
          Effect.flatMap((ended) =>
            Option.isSome(ended)
              ? tell(running, ended.value).pipe(Effect.map(Option.some))
              : Effect.succeed(Option.none<Ended>())
          )
        ),
      evict: (running) =>
        Effect.sync(() => {
          if (known.get(running.job) === running) {
            known.delete(running.job);
          }
        }),
      find: (job) => Effect.sync(() => Option.fromNullishOr(known.get(job))),
      start: (request, limit, fresh) =>
        Effect.suspend(() => {
          const existing = known.get(request.job);
          if (existing !== undefined && joinable(existing, fresh)) {
            return Effect.succeed(existing);
          }
          const running: Running = {
            ended: undefined,
            finished: Deferred.makeUnsafe<Ended>(),
            bucket: request.bucket,
            firstGiven: false,
            job: request.job,
            keeping: undefined,
            render: randomUUID(),
            tally: newTally(),
            told: false,
            total: request.clips.length,
            usedDefaultLanguage:
              request.resolution.usedDefaultLanguage === true,
          };
          known.set(request.job, running);
          return Effect.forkIn(run(request, running, limit), scope).pipe(
            Effect.as(running)
          );
        }),
    };
  })
);
