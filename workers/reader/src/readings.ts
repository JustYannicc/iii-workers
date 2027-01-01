// The reads under way. A read runs in the worker's own scope, not in the call that asked for it:
// a caller that stops waiting leaves it running, and the next call for the same link finds it.
// Each read is one wide event of its own (`reader.read`), in the trace of the call that started
// it, with every step it took; its session (`reading`, see session.ts) is closed with how it ended.
import { randomUUID } from "node:crypto";

import { makeJobs, newProgress } from "container-job/jobs";
import type { Job as RecordOf } from "container-job/jobs";
import { Context, Duration, Effect, Layer } from "effect";
import type { Option } from "effect";
import { set } from "evlog/effect";

import type { Kind, Reason, Step } from "./contracts.ts";
import { makeNotifier } from "./finished.ts";
import { Progress } from "./progress.ts";
import type { ReadingProgress } from "./progress.ts";
import type { Kept, Reading } from "./reading.ts";
import { onLogs } from "./redact.ts";
import { readingSession } from "./session.ts";
import type { ReadingSessions } from "./session.ts";
import { Trouble } from "./trouble.ts";

export interface Failure {
  readonly stopped: boolean;
  readonly reason: Reason;
  readonly message: string;
  readonly steps: readonly Step[];
}

export type Running = RecordOf<Kept, Failure, ReadingProgress>;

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
  readonly job: Running;
  readonly started: boolean;
}

export class Readings extends Context.Service<
  Readings,
  {
    /** Announce the result once for all callers told working. */
    readonly notify: (job: Running) => Effect.Effect<void>;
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
     * Forget a read that failed at least `failedOlderThan` ago, or one that ended at least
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
    const registry = yield* makeJobs<Kept, Failure, ReadingProgress>();
    const notify = yield* makeNotifier;
    const sessions = yield* Effect.context<ReadingSessions>();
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

    const start = <R>(options: StartOptions<R>) => {
      const progress: ReadingProgress = {
        ...newProgress(),
        kind: options.kind,
        readId: randomUUID(),
      };
      const fields = (seconds: number) => ({
        id: progress.readId,
        kind: progress.kind,
        link: onLogs(options.link),
        seconds,
        steps: progress.steps,
        way: options.way,
      });
      return registry.start<Reading, Trouble, R>({
        event: "reader.read",
        id: options.id,
        limit: options.limit,
        progress,
        work: Effect.provideService(options.work, Progress, progress),
        timeout: () =>
          new Trouble({
            message: `It was not read within ${Duration.format(options.limit)} (${progress.stage}).`,
            reason: "timeout",
          }),
        complete: (reading, seconds) =>
          Effect.gen(function* done() {
            const kept: Kept = {
              link: options.link,
              readAt: new Date().toISOString(),
              readId: progress.readId,
              reading,
              steps: [...progress.steps],
            };
            if (kept.reading.complete) {
              yield* options.keep(kept);
            }
            const ended = {
              chars: kept.reading.text.length,
              complete: kept.reading.complete,
              seconds,
            };
            yield* set({
              outcome: "success",
              reader: {
                ...fields(seconds),
                ...ended,
                url: onLogs(kept.reading.url),
                warnings: kept.reading.warnings.length,
              },
            });
            yield* closeSession(progress.readId, {
              ...ended,
              kind: kept.reading.kind,
              outcome: "success",
            });

            return kept;
          }),
        failure: (trouble, stopped) => ({
          message:
            trouble?.message ??
            (stopped
              ? STOPPED
              : "The reader failed in a way it does not know."),
          reason: trouble?.reason ?? "failed",
          stopped,
          steps: [...progress.steps],
        }),
        failed: (failure, seconds, stopped) =>
          Effect.gen(function* failed() {
            yield* set({
              outcome: "failure",
              reader: {
                ...fields(seconds),
                reason: failure.reason,
              },
            });
            const ended = { kind: progress.kind, seconds };
            yield* closeSession(
              progress.readId,
              stopped
                ? { ...ended, outcome: "stopped" }
                : { ...ended, outcome: "failure", reason: failure.reason }
            );
          }),
        retain: (failure) =>
          failure && PASSING.has(failure.reason) ? LINGER_PASSING : LINGER,
      });
    };
    return { find: registry.find, forget: registry.forget, notify, start };
  })
);
