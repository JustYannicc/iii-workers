/* oxlint-disable max-classes-per-file -- the jobs and the event they raise are one service and the small one it needs */
// The jobs under way. A job runs in the worker's own scope, not in the call that asked for it:
// a caller that stops waiting leaves it running, and the next call with the same input finds it.
// Each job is one wide event of its own (`media.job`), in the trace of the call that started
// it, with every step it took; each stage and its end are raised as media::on-job.
import { makeJobs, newProgress } from "container-job/jobs";
import type { ProgressState } from "container-job/jobs";
import { Context, Duration, Effect, Layer } from "effect";
import { set } from "evlog/effect";

import type {
  DetailsDone,
  CaptionsDone,
  TranscriptDone,
  DownloadDone,
  JobEvent,
  Reason,
  Step,
} from "./contracts.ts";
import { Progress } from "./progress.ts";
import { onLogs } from "./redact.ts";
import { Trouble } from "./trouble.ts";

export interface Failure {
  readonly reason: Reason;
  readonly message: string;
  readonly steps: readonly Step[];
}

interface StartOptions<A, R> {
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

// Separate registries keep each function's result type attached to its keys.
const forFunction = <A>() =>
  Effect.gen(function* jobsService() {
    const registry = yield* makeJobs<A, Failure, ProgressState>();
    const announce = yield* Announce;
    const start = <R>(options: StartOptions<A, R>) => {
      const tell = (
        stage: string,
        status: JobEvent["status"],
        failure?: Failure
      ) =>
        announce.send({
          function: options.function,
          id: options.id,
          message: failure?.message ?? null,
          reason: failure?.reason ?? null,
          stage,
          status,
          subject: options.subject,
        });
      const progress = newProgress((stage) => tell(stage, "working"));
      const fields = (seconds: number) => ({
        function: options.function,
        id: options.id,
        seconds,
        steps: progress.steps,
        subject: onLogs(options.subject),
      });
      return registry.start<A, Trouble, R>({
        event: "media.job",
        id: options.id,
        limit: options.limit,
        progress,
        work: Effect.provideService(options.work, Progress, progress),
        timeout: () =>
          new Trouble({
            message: `It was not done within ${Duration.format(options.limit)} (${progress.stage}).`,
            reason: "timeout",
          }),
        complete: (value, seconds) =>
          Effect.gen(function* done() {
            yield* options.keep(value);
            yield* set({ media: fields(seconds), outcome: "success" });
            yield* tell(progress.stage, "done");
            return value;
          }),
        failure: (trouble, stopped) => ({
          message:
            trouble?.message ??
            (stopped
              ? STOPPED
              : "The media worker failed in a way it does not know."),
          reason: trouble?.reason ?? "failed",
          steps: [...progress.steps],
        }),
        failed: (failure, seconds) =>
          Effect.gen(function* failed() {
            yield* set({
              media: {
                ...fields(seconds),
                message: failure.message,
                reason: failure.reason,
              },
              outcome: "failure",
            });
            yield* tell(progress.stage, "failed", failure);
          }),
        retain: (failure) =>
          failure && PASSING.has(failure.reason) ? LINGER_PASSING : LINGER,
      });
    };
    return { find: registry.find, forget: registry.forget, start };
  });

export type FunctionJobs<A> = Effect.Success<ReturnType<typeof forFunction<A>>>;

export class Jobs extends Context.Service<
  Jobs,
  {
    readonly details: FunctionJobs<DetailsDone>;
    readonly captions: FunctionJobs<CaptionsDone>;
    readonly transcript: FunctionJobs<TranscriptDone>;
    readonly download: FunctionJobs<DownloadDone>;
  }
>()("media/Jobs") {}

export const jobsLive = Layer.effect(
  Jobs,
  Effect.all({
    details: forFunction<DetailsDone>(),
    captions: forFunction<CaptionsDone>(),
    transcript: forFunction<TranscriptDone>(),
    download: forFunction<DownloadDone>(),
  })
);
