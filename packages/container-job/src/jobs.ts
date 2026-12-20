import { Cause, Deferred, Duration, Effect, Exit, Option } from "effect";
import { withLogger } from "evlog/effect";

import type { ProgressState } from "./progress.ts";

export { newProgress, reporting } from "./progress.ts";
export type { ProgressState } from "./progress.ts";

export interface Job<A, F, P extends ProgressState> {
  readonly id: string;
  readonly startedAt: number;
  endedAt: number | null;
  failed: boolean;
  readonly progress: P;
  readonly result: Deferred.Deferred<A, F>;
}

interface Start<A, F, P extends ProgressState, B, E, R> {
  readonly id: string;
  readonly event: string;
  readonly progress: P;
  readonly work: Effect.Effect<B, E, R>;
  readonly limit: Duration.Duration;
  readonly timeout: () => E;
  /** Complete any storage and reporting before releasing waiters. */
  readonly complete: (value: B, seconds: number) => Effect.Effect<A>;
  readonly failure: (error: E | undefined, stopped: boolean) => F;
  readonly failed: (
    failure: F,
    seconds: number,
    stopped: boolean
  ) => Effect.Effect<void>;
  readonly retain: (failure?: F) => Duration.Duration;
}

const run = <A, F, P extends ProgressState, B, E, R>(
  job: Job<A, F, P>,
  options: Start<A, F, P, B, E, R>
) => {
  const elapsed = () => ((job.endedAt ?? Date.now()) - job.startedAt) / 1000;
  const fail = (cause: Cause.Cause<E>) =>
    Effect.gen(function* failJob() {
      const error = Option.getOrUndefined(Cause.findErrorOption(cause));
      const stopped = Cause.hasInterrupts(cause);
      const failure = options.failure(error, stopped);
      if (error === undefined && !stopped) {
        yield* Effect.logError(cause);
      }
      job.failed = true;
      // A stop must not release waiters halfway through closing a session or raising its final event.
      yield* options
        .failed(failure, elapsed(), stopped)
        .pipe(
          Effect.ensuring(Deferred.fail(job.result, failure)),
          Effect.uninterruptible
        );
      return options.retain(failure);
    });

  return Effect.gen(function* runJob() {
    const exit = yield* Effect.exit(
      options.work.pipe(
        Effect.timeoutOrElse({
          duration: options.limit,
          orElse: () => Effect.fail(options.timeout()),
        })
      )
    );
    job.endedAt = Date.now();
    if (Exit.isFailure(exit)) {
      return yield* fail(exit.cause);
    }
    const value = yield* options.complete(exit.value, elapsed());
    yield* Deferred.succeed(job.result, value);
    return options.retain();
  }).pipe(
    // Shutdown or a defect in completion must also release everyone waiting.
    Effect.onExit((exit) =>
      Exit.isFailure(exit) && !Deferred.isDoneUnsafe(job.result)
        ? fail(exit.cause)
        : Effect.void
    ),
    withLogger(options.event)
  );
};

/** Build once in the worker layer. A key must always name the same result type. */
export const makeJobs = <A, F, P extends ProgressState>() =>
  Effect.gen(function* makeRegistry() {
    const scope = yield* Effect.scope;
    const known = new Map<string, Job<A, F, P>>();
    const start = <B, E, R>(options: Start<A, F, P, B, E, R>) =>
      Effect.suspend(() => {
        const { id } = options;
        const existing = known.get(id);
        if (existing !== undefined) {
          return Effect.succeed({ job: existing, started: false });
        }
        const job: Job<A, F, P> = {
          endedAt: null,
          failed: false,
          id,
          progress: options.progress,
          result: Deferred.makeUnsafe<A, F>(),
          startedAt: Date.now(),
        };
        // No yield between lookup and insertion. Only this generation can remove itself.
        known.set(id, job);
        return Effect.forkIn(
          run(job, options).pipe(
            Effect.flatMap(Effect.sleep),
            Effect.ensuring(
              Effect.sync(() => {
                if (known.get(id) === job) {
                  known.delete(id);
                }
              })
            )
          ),
          scope
        ).pipe(Effect.as({ job, started: true }));
      });
    return {
      find: (id: string) =>
        Effect.sync(() => Option.fromNullishOr(known.get(id))),
      forget: (
        id: string,
        olderThan: Duration.Duration,
        failedOlderThan = Duration.zero
      ) =>
        Effect.sync(() => {
          const job = known.get(id);
          if (
            job === undefined ||
            job.endedAt === null ||
            !Deferred.isDoneUnsafe(job.result)
          ) {
            return;
          }
          const after = job.failed ? failedOlderThan : olderThan;
          if (Date.now() - job.endedAt >= Duration.toMillis(after)) {
            known.delete(id);
          }
        }),
      start,
    };
  });

/** The caller's budget ends only its wait. The worker still owns the running fiber. */
export const waitFor = <A, F, P extends ProgressState>(
  job: Job<A, F, P>,
  seconds: number
) =>
  Deferred.await(job.result).pipe(
    Effect.timeoutOption(Duration.seconds(seconds))
  );

export const working = <A, F, P extends ProgressState>({
  id,
  progress,
  startedAt,
}: Job<A, F, P>) => ({
  elapsed_seconds: Math.round((Date.now() - startedAt) / 100) / 10,
  expected_seconds:
    progress.expectedEnd === null
      ? null
      : Math.max(1, Math.round((progress.expectedEnd - Date.now()) / 1000)),
  id,
  stage: progress.stage,
  status: "working" as const,
  steps: [...progress.steps],
});
