/* oxlint-disable max-classes-per-file -- the jobs and the event they raise are one service and the small one it needs */
// The jobs under way. A job runs in the worker's own scope, not in the call that asked for it:
// a caller that stops waiting leaves it running, and the next call with the same input finds it.
// Each job is one wide event of its own (`media.job`), in the trace of the call that started
// it, with every step it took; each stage and its end are raised as media::on-job.
//
// Adapted from reader's readings.ts. This lives in the process's memory: a restart
// loses the jobs under way, and the next call for such a job starts over.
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

import type { JobEvent, Reason, Step } from "./contracts.ts";
import { newProgress, Progress } from "./progress.ts";
import type { ProgressState } from "./progress.ts";
import { onLogs } from "./redact.ts";
import { Trouble } from "./trouble.ts";

export interface Failure {
  readonly reason: Reason;
  readonly message: string;
  readonly steps: readonly Step[];
}

export interface Job<A> {
  readonly id: string;
  readonly startedAt: number;
  /** When it ended, in epoch milliseconds; null while it runs. */
  endedAt: number | null;
  failed: boolean;
  readonly progress: ProgressState;
  readonly result: Deferred.Deferred<A, Failure>;
}

export interface StartOptions<A, R> {
  readonly id: string;
  /** The function that asked, such as media::transcript. */
  readonly function: string;
  /** The link, or bucket/key of a file. */
  readonly subject: string;
  /** The longest the work may take before it is ended. */
  readonly limit: Duration.Duration;
  readonly work: Effect.Effect<A, Trouble, R | Progress>;
  /** Called with the result before anyone waiting hears of it. */
  readonly keep: (result: A) => Effect.Effect<void>;
}

/** Tells observers of media::on-job; it never fails the job. */
export class Announce extends Context.Service<
  Announce,
  { readonly send: (event: JobEvent) => Effect.Effect<void> }
>()("media/Announce") {}

// A finished job stays findable for a while, so a caller that was told "working" gets the
// result, or the failure, on its next call instead of starting the job again. A failure that
// may pass (a timeout, a site's own error, a missing tool) is forgotten sooner than one that
// will not (no such video, refused).
const STOPPED =
  "The media worker was stopped before this job was done (it restarted). Call again: the job starts over.";

const LINGER = Duration.minutes(10);
const LINGER_PASSING = Duration.minutes(1);
const PASSING = new Set<Reason>(["timeout", "failed", "unavailable"]);

/** A job, and whether this call is the one that started it. */
export interface Started<A> {
  readonly job: Job<A>;
  readonly started: boolean;
}

export class Jobs extends Context.Service<
  Jobs,
  {
    /** The job under way, or just finished, for this id; its result is what the id's function gives. */
    readonly find: <A>(id: string) => Effect.Effect<Option.Option<Job<A>>>;
    /**
     * The job for this id: the one under way or just finished when there is one, else a new
     * one. Two callers at once get the same job. The work outlives the caller.
     */
    readonly start: <A, R>(
      options: StartOptions<A, R>
    ) => Effect.Effect<Started<A>, never, R>;
    /** Forget a job that failed, or one that ended more than `olderThan` ago. A job under way stays. */
    readonly forget: (
      id: string,
      olderThan: Duration.Duration
    ) => Effect.Effect<void>;
  }
>()("media/Jobs") {}

export const jobsLive = Layer.effect(
  Jobs,
  Effect.gen(function* makeJobs() {
    const scope = yield* Effect.scope;
    const announce = yield* Announce;
    const known = new Map<string, Job<unknown>>();

    const run = <A, R>(options: StartOptions<A, R>, job: Job<A>) => {
      const { progress } = job;
      const tell = (
        status: JobEvent["status"],
        failure: Failure | null = null
      ) =>
        announce.send({
          function: options.function,
          id: options.id,
          message: failure?.message ?? null,
          reason: failure?.reason ?? null,
          stage: progress.stage,
          status,
          subject: options.subject,
        });
      const work = options.work.pipe(
        Effect.timeoutOrElse({
          duration: options.limit,
          orElse: () =>
            Effect.fail(
              new Trouble({
                message: `It was not done within ${Duration.format(options.limit)} (${progress.stage}).`,
                reason: "timeout",
              })
            ),
        }),
        Effect.provideService(Progress, progress)
      );
      const fail = (failure: Failure) =>
        Effect.gen(function* failJob() {
          job.failed = true;
          yield* tell("failed", failure);
          yield* Deferred.fail(job.result, failure);
        });
      return Effect.gen(function* runJob() {
        const exit = yield* Effect.exit(work);
        job.endedAt = Date.now();
        const fields = {
          function: options.function,
          id: options.id,
          seconds: (job.endedAt - job.startedAt) / 1000,
          steps: progress.steps,
          subject: onLogs(options.subject),
        };
        if (Exit.isSuccess(exit)) {
          yield* options.keep(exit.value);
          yield* set({ media: fields, outcome: "success" });
          yield* tell("done");
          yield* Deferred.succeed(job.result, exit.value);
          return LINGER;
        }
        const trouble = Option.getOrUndefined(Exit.findErrorOption(exit));
        const failure: Failure = {
          message:
            trouble?.message ??
            (Exit.hasInterrupts(exit)
              ? STOPPED
              : "The media worker failed in a way it does not know."),
          reason: trouble?.reason ?? "failed",
          steps: [...progress.steps],
        };
        yield* set({
          media: {
            ...fields,
            message: failure.message,
            reason: failure.reason,
          },
          outcome: "failure",
        });
        if (trouble === undefined && !Exit.hasInterrupts(exit)) {
          yield* Effect.logError(exit.cause);
        }
        yield* fail(failure);
        return PASSING.has(failure.reason) ? LINGER_PASSING : LINGER;
      }).pipe(
        // An event of its own: the caller's may be long sent by the time the job ends.
        withLogger("media.job"),
        // The job did not get to say how it ended: the worker is stopping, or this code failed.
        // Nobody waits forever.
        Effect.onExit((exit) =>
          Exit.isSuccess(exit) || Deferred.isDoneUnsafe(job.result)
            ? Effect.void
            : fail({
                message: Exit.hasInterrupts(exit)
                  ? STOPPED
                  : "The media worker failed in a way it does not know.",
                reason: "failed",
                steps: [...progress.steps],
              })
        ),
        Effect.flatMap(Effect.sleep),
        Effect.ensuring(
          Effect.sync(() => {
            if (known.get(options.id) === job) {
              known.delete(options.id);
            }
          })
        )
      );
    };

    return {
      find: <A>(id: string) =>
        Effect.sync(() =>
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the id names the function and its input, so the job under it holds this function's result
          Option.fromNullishOr(known.get(id) as Job<A> | undefined)
        ),
      forget: (id, olderThan) =>
        Effect.sync(() => {
          const job = known.get(id);
          if (
            job !== undefined &&
            job.endedAt !== null &&
            (job.failed ||
              Date.now() - job.endedAt >= Duration.toMillis(olderThan))
          ) {
            known.delete(id);
          }
        }),
      // Nothing yields between looking the id up and taking it, so two callers cannot both start.
      start: <A, R>(options: StartOptions<A, R>) =>
        Effect.suspend((): Effect.Effect<Started<A>, never, R> => {
          const existing = known.get(options.id);
          if (existing !== undefined) {
            return Effect.succeed({
              // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the id names the function and its input, so the job under it holds this function's result
              job: existing as Job<A>,
              started: false,
            });
          }
          const job: Job<A> = {
            endedAt: null,
            failed: false,
            id: options.id,
            progress: newProgress((stage) =>
              announce.send({
                function: options.function,
                id: options.id,
                message: null,
                reason: null,
                stage,
                status: "working",
                subject: options.subject,
              })
            ),
            result: Deferred.makeUnsafe<A, Failure>(),
            startedAt: Date.now(),
          };
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- jobs of every result type share one map; `start` and `find` callers know theirs by the id
          known.set(options.id, job as Job<unknown>);
          // The fork takes the caller's services with it, and nothing else of the caller's.
          return Effect.forkIn(run(options, job), scope).pipe(
            Effect.as({ job, started: true })
          );
        }),
    };
  })
);
