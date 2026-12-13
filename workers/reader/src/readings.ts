// The reads under way. A read runs in the worker's own scope, not in the call that asked for it:
// a caller that stops waiting leaves it running, and the next call for the same link finds it.
// Each read is one wide event of its own (`reader.read`), in the trace of the call that started
// it, with every step it took; its session (`reading`, see session.ts) is closed with how it ended.
//
// This lives in the process's memory: a restart loses the reads under way, and the next call for
// such a link starts over.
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

import type { Kind, Reason, Step } from "./contracts.ts";
import { newProgress, Progress } from "./progress.ts";
import type { ProgressState } from "./progress.ts";
import type { Kept, Reading } from "./reading.ts";
import { onLogs } from "./redact.ts";
import { readingSession } from "./session.ts";
import type { ReadingSessions } from "./session.ts";
import { Trouble } from "./trouble.ts";

export interface Failure {
  readonly reason: Reason;
  readonly message: string;
  readonly steps: readonly Step[];
}

export interface Running {
  readonly id: string;
  readonly startedAt: number;
  /** When it ended, in epoch milliseconds; null while it runs. */
  endedAt: number | null;
  failed: boolean;
  readonly progress: ProgressState;
  readonly result: Deferred.Deferred<Kept, Failure>;
}

export interface StartOptions<R> {
  readonly id: string;
  readonly link: string;
  readonly way: string;
  readonly kind: Kind | null;
  /** The longest the work may take before it is ended. */
  readonly limit: Duration.Duration;
  readonly work: Effect.Effect<Reading, Trouble, R | Progress>;
  /** Called with a finished read, before anyone waiting hears of it. */
  readonly keep: (kept: Kept) => Effect.Effect<void>;
}

// A finished read stays findable for a while, so a caller that was told "working" gets the
// result, or the failure, on its next call instead of starting the read again. A failure that
// may pass (a timeout, a site's own error, a missing tool) is forgotten sooner than one that
// will not (no such page, refused).
const STOPPED =
  "The reader was stopped before this read was done (its worker restarted). Call again: the read starts over.";

const LINGER = Duration.minutes(10);
const LINGER_PASSING = Duration.minutes(1);
const PASSING = new Set<Reason>(["timeout", "failed", "unavailable"]);

/** A read, and whether this call is the one that started it. */
export interface Started {
  readonly running: Running;
  readonly started: boolean;
}

export class Readings extends Context.Service<
  Readings,
  {
    /** The read under way, or just finished, for this id. */
    readonly find: (id: string) => Effect.Effect<Option.Option<Running>>;
    /**
     * The read for this id: the one under way or just finished when there is one, else a new
     * one. Two callers at once get the same read. The work outlives the caller.
     */
    readonly start: <R>(
      options: StartOptions<R>
    ) => Effect.Effect<Started, never, R>;
    /**
     * Forget a read that failed more than `failedOlderThan` ago, or one that ended well more than
     * `olderThan` ago. A read under way stays.
     */
    readonly forget: (
      id: string,
      olderThan: Duration.Duration,
      failedOlderThan: Duration.Duration
    ) => Effect.Effect<void>;
  }
>()("reader/Readings") {}

export const readingsLive = Layer.effect(
  Readings,
  Effect.gen(function* makeReadings() {
    const scope = yield* Effect.scope;
    const sessions = yield* Effect.context<ReadingSessions>();
    const known = new Map<string, Running>();
    /** End the read's session with how the read ended. */
    const closeSession = (
      id: string,
      ended: {
        readonly outcome: "success" | "failure" | "stopped";
        readonly [field: string]: unknown;
      }
    ) =>
      readingSession
        .close(id, { reader: ended })
        .pipe(Effect.provide(sessions));

    const run = <R>(options: StartOptions<R>, running: Running) => {
      const { progress } = running;
      const work = options.work.pipe(
        Effect.timeoutOrElse({
          duration: options.limit,
          orElse: () =>
            Effect.fail(
              new Trouble({
                message: `It was not read within ${Duration.format(options.limit)} (${progress.stage}).`,
                reason: "timeout",
              })
            ),
        }),
        Effect.provideService(Progress, progress)
      );
      return Effect.gen(function* runRead() {
        const exit = yield* Effect.exit(work);
        running.endedAt = Date.now();
        const fields = {
          id: options.id,
          kind: progress.kind,
          link: onLogs(options.link),
          seconds: (running.endedAt - running.startedAt) / 1000,
          steps: progress.steps,
          way: options.way,
        };
        if (Exit.isSuccess(exit)) {
          const kept: Kept = {
            link: options.link,
            readAt: new Date().toISOString(),
            reading: exit.value,
            steps: [...progress.steps],
          };
          if (kept.reading.complete) {
            yield* options.keep(kept);
          }
          const ended = {
            chars: kept.reading.text.length,
            complete: kept.reading.complete,
            seconds: fields.seconds,
          };
          yield* set({
            outcome: "success",
            reader: {
              ...fields,
              ...ended,
              url: onLogs(kept.reading.url),
              warnings: kept.reading.warnings.length,
            },
          });
          yield* closeSession(options.id, {
            ...ended,
            kind: kept.reading.kind,
            outcome: "success",
          });
          yield* Deferred.succeed(running.result, kept);
          return LINGER;
        }
        const trouble = Option.getOrUndefined(Exit.findErrorOption(exit));
        const failure: Failure = {
          message:
            trouble?.message ??
            (Exit.hasInterrupts(exit)
              ? STOPPED
              : "The reader failed in a way it does not know."),
          reason: trouble?.reason ?? "failed",
          steps: [...progress.steps],
        };
        yield* set({
          outcome: "failure",
          reader: {
            ...fields,
            message: failure.message,
            reason: failure.reason,
          },
        });
        if (trouble === undefined && !Exit.hasInterrupts(exit)) {
          yield* Effect.logError(exit.cause);
        }
        yield* closeSession(options.id, {
          kind: progress.kind,
          outcome: "failure",
          reason: failure.reason,
          seconds: fields.seconds,
        });
        running.failed = true;
        yield* Deferred.fail(running.result, failure);
        return PASSING.has(failure.reason) ? LINGER_PASSING : LINGER;
      }).pipe(
        // An event of its own: the caller's may be long sent by the time the read ends.
        withLogger("reader.read"),
        // The read did not get to say how it ended: the worker is stopping, or this code failed.
        // Nobody waits forever, and the session is closed here: left open, the calls of a retry
        // after the restart would be counted into it.
        Effect.onExit((exit) =>
          Exit.isSuccess(exit) || Deferred.isDoneUnsafe(running.result)
            ? Effect.void
            : closeSession(options.id, {
                kind: progress.kind,
                outcome: Exit.hasInterrupts(exit) ? "stopped" : "failure",
                seconds: (Date.now() - running.startedAt) / 1000,
              }).pipe(
                Effect.andThen(
                  Deferred.fail(running.result, {
                    message: Exit.hasInterrupts(exit)
                      ? STOPPED
                      : "The reader failed in a way it does not know.",
                    reason: "failed",
                    steps: [...progress.steps],
                  })
                )
              )
        ),
        Effect.flatMap(Effect.sleep),
        Effect.ensuring(
          Effect.sync(() => {
            if (known.get(options.id) === running) {
              known.delete(options.id);
            }
          })
        )
      );
    };

    return {
      find: (id) => Effect.sync(() => Option.fromNullishOr(known.get(id))),
      forget: (id, olderThan, failedOlderThan) =>
        Effect.sync(() => {
          const running = known.get(id);
          if (running === undefined || running.endedAt === null) {
            return;
          }
          const age = Date.now() - running.endedAt;
          const after = running.failed ? failedOlderThan : olderThan;
          if (age >= Duration.toMillis(after)) {
            known.delete(id);
          }
        }),
      // Nothing yields between looking the id up and taking it, so two callers cannot both start.
      start: <R>(options: StartOptions<R>) =>
        Effect.suspend((): Effect.Effect<Started, never, R> => {
          const existing = known.get(options.id);
          if (existing !== undefined) {
            return Effect.succeed({ running: existing, started: false });
          }
          const running: Running = {
            endedAt: null,
            failed: false,
            id: options.id,
            progress: newProgress(options.kind),
            result: Deferred.makeUnsafe<Kept, Failure>(),
            startedAt: Date.now(),
          };
          known.set(options.id, running);
          // The fork takes the caller's services with it, and nothing else of the caller's.
          return Effect.forkIn(run(options, running), scope).pipe(
            Effect.as({ running, started: true })
          );
        }),
    };
  })
);
