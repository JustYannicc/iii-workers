// What one process keeps for one kind of session: an idle timer per session it follows (at most
// `maxOpen`), the stored values it last saw, and the sweep that finds sessions no timer here
// follows (another copy stopped, a restart, a store that was away). Writes go through the lanes
// of session-writer.ts; closes through session-close.ts.
import { randomUUID } from "node:crypto";

import {
  Clock,
  Duration,
  Effect,
  FiberMap,
  Option,
  Schedule,
  Stream,
} from "effect";

import { CurrentInvocation, IIIWorker } from "./service.ts";
import { makeCloser } from "./session-close.ts";
import { emitSession } from "./session-event.ts";
import { parse } from "./session-record.ts";
import type { Amounts } from "./session-record.ts";
import { sessionStore } from "./session-store.ts";
import { makeWriter } from "./session-writer.ts";

/** Stored values kept in memory to swap against without a read first. */
const CACHED = 1000;
const SWEEP_CONCURRENCY = 8;
const MIN_SWEEP = Duration.minutes(1);
const MAX_SWEEP = Duration.hours(1);
const MAX_CHECK_BACKOFF = Duration.toMillis(Duration.minutes(1));

/** A Map used as a least-recently-used list: `bump` moves a key to the end. */
const bump = <V>(map: Map<string, V>, key: string, value: V) => {
  map.delete(key);
  map.set(key, value);
};

/** The sessions of kind `name` for as long as the scope lives: touch them, sweep the store. */
export const keepSessions = (options: {
  readonly name: string;
  readonly idle: Duration.Duration;
  readonly maxOpen: number;
}) =>
  Effect.gen(function* keeper() {
    const { idle, maxOpen } = options;
    const sweepEvery = Duration.clamp(idle, {
      maximum: MAX_SWEEP,
      minimum: MIN_SWEEP,
    });
    const worker = yield* IIIWorker;
    const store = sessionStore(
      worker,
      `sessions.${worker.name}.${options.name}`
    );
    const closer = makeCloser({
      emit: (session, end) =>
        emitSession(options.name, worker.name, session, end),
      owner: randomUUID(),
      store,
    });
    // Keys with an idle timer here, least recently touched first, with their last touch.
    const tracked = new Map<string, number>();
    const cached = new Map<string, unknown>();
    const failures = new Map<string, number>();
    const timers = yield* FiberMap.make<string>();
    const expireRef: { current: (key: string) => Effect.Effect<void> } = {
      current: () => Effect.void,
    };

    const schedule = (key: string, after: Duration.Duration) =>
      FiberMap.run(
        timers,
        key,
        Effect.sleep(after).pipe(
          Effect.andThen(Effect.suspend(() => expireRef.current(key)))
        )
      ).pipe(Effect.asVoid);
    const untrack = (key: string) =>
      Effect.suspend(() => {
        tracked.delete(key);
        cached.delete(key);
        failures.delete(key);
        return FiberMap.remove(timers, key);
      });
    // Past `maxOpen`, the least recently touched session's timer goes; a sweep finds it again.
    const track = (key: string, last: number) =>
      Effect.gen(function* trackKey() {
        bump(tracked, key, last);
        for (const [oldest] of tracked) {
          if (tracked.size <= maxOpen) {
            break;
          }
          yield* untrack(oldest);
        }
      });

    const writer = yield* makeWriter({
      cache: {
        delete: (key) => {
          cached.delete(key);
        },
        get: (key) => cached.get(key),
        has: (key) => cached.has(key),
        set: (key, value) => {
          bump(cached, key, value);
          for (const [oldest] of cached) {
            if (cached.size <= CACHED) {
              break;
            }
            cached.delete(oldest);
          }
        },
      },
      checkLater: (key, after) =>
        Effect.gen(function* checkLater() {
          const attempt = failures.get(key) ?? 0;
          failures.set(key, attempt + 1);
          yield* track(key, tracked.get(key) ?? 0);
          yield* schedule(
            key,
            after ??
              Duration.millis(Math.min(MAX_CHECK_BACKOFF, 1000 * 2 ** attempt))
          );
        }),
      closer,
      idle,
      onGone: untrack,
      onOpen: (key, last) =>
        Effect.gen(function* onOpen() {
          failures.delete(key);
          yield* track(key, last);
          const left =
            last + Duration.toMillis(idle) - (yield* Clock.currentTimeMillis);
          yield* schedule(key, Duration.millis(Math.max(0, left)));
        }),
      store,
    });
    expireRef.current = writer.expire;

    /** One stored key: resume its timer, emit it if idle, recover it if its closer died. */
    const inspect = (key: string) =>
      Effect.gen(function* inspectKey() {
        if (tracked.has(key) || writer.busy(key)) {
          return;
        }
        const raw = yield* store.get(key);
        const found = parse(raw);
        if (found.kind === "open") {
          const quiet = (yield* Clock.currentTimeMillis) - found.session.last;
          if (quiet >= Duration.toMillis(idle)) {
            yield* writer.expire(key);
          } else if (tracked.size < maxOpen) {
            bump(cached, key, raw);
            yield* track(key, found.session.last);
            yield* schedule(
              key,
              Duration.millis(Duration.toMillis(idle) - quiet)
            );
          }
        } else if (found.kind === "closing" || found.kind === "gone") {
          // The expiry check recovers it once its owner's lease has run out.
          yield* writer.expire(key);
        }
      }).pipe(Effect.ignore);

    // Every key, then each record on its own: a large store never has to fit in one message.
    const sweep = store.keys.pipe(
      Effect.flatMap((keys) =>
        Effect.forEach(keys, inspect, {
          concurrency: SWEEP_CONCURRENCY,
          discard: true,
        })
      )
    );
    const warn = ({ message }: { readonly message: string }) =>
      Effect.logWarning(`${options.name} sessions not swept: ${message}`);
    const sweepOrWarn = sweep.pipe(Effect.catch(warn));
    // At start until it works once (the engine may be away), then every `idle` (at least a
    // minute, at most an hour) and after every reconnect.
    yield* sweep.pipe(
      Effect.retry(
        Schedule.min([
          Schedule.exponential("1 second"),
          Schedule.spaced("1 minute"),
        ])
      ),
      Effect.andThen(
        sweepOrWarn.pipe(Effect.delay(sweepEvery), Effect.forever)
      ),
      Effect.forkScoped
    );
    yield* worker.reconnects.pipe(
      Stream.runForEach(() => sweepOrWarn),
      Effect.forkScoped
    );
    // At a clean stop, writes still waiting get a moment to land.
    yield* Effect.addFinalizer(() =>
      Effect.gen(function* flushWrites() {
        yield* writer.flush(Duration.seconds(2));
        const left = writer.pending();
        if (left > 0) {
          yield* Effect.logWarning(
            `${options.name} sessions: writes to ${left} keys not stored at shutdown`
          );
        }
      })
    );

    const touch = (
      key: string,
      fields: Record<string, unknown>,
      amounts: Amounts,
      close: boolean
    ) =>
      Effect.gen(function* touchSession() {
        const invocation = yield* CurrentInvocation;
        const span = Option.getOrUndefined(
          yield* Effect.option(Effect.currentSpan)
        );
        const at = yield* Clock.currentTimeMillis;
        return yield* writer.touch(
          key,
          {
            amounts,
            at,
            fields,
            invocation: invocation?.invocationId,
            link:
              span === undefined
                ? undefined
                : { spanId: span.spanId, traceId: span.traceId },
          },
          close
        );
      });

    return { sweep: sweepOrWarn, touch };
  });
