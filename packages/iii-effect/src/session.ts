// A wide event for a unit wider than one invocation, such as a chat thread: opened under a key by
// the first invocation that touches it, extended by later ones, emitted when it is closed or after
// an idle time. The open session lives in iii's state worker, written on every `set`, so a
// restart continues it under the same id, a crash loses at most the write in flight, and every
// copy of the worker shares it. Each invocation's own event points at it.
import { randomBytes } from "node:crypto";

import {
  Clock,
  Context,
  Duration,
  Effect,
  FiberMap,
  Layer,
  Option,
} from "effect";
import { set } from "evlog/effect";

import { messageOf } from "./errors.ts";
import { CurrentInvocation, IIIWorker } from "./service.ts";
import { emitSession } from "./session-event.ts";
import { isStored, opened, touched } from "./session-record.ts";
import type { Stored } from "./session-record.ts";
import { sessionStore } from "./session-store.ts";

/** A session the store could not write: the invocation's event says so; the handler goes on. */
const noteFailure = (name: string, key: string) => (failure: unknown) =>
  set({ session: { [name]: { error: messageOf(failure), key } } }).pipe(
    Effect.as(undefined)
  );

/** The default most open sessions one process keeps timers for; past it the stalest is evicted. */
export const DEFAULT_MAX_OPEN = 10_000;

export interface OpenSessions<Name extends string> {
  readonly name: Name;
  readonly touch: (
    key: string,
    fields: Record<string, unknown>,
    end: "closed" | undefined
  ) => Effect.Effect<
    | { readonly id: string; readonly trace: string; readonly dropped: boolean }
    | undefined
  >;
}

export interface Session<Name extends string> {
  readonly name: Name;
  /**
   * Add `fields` to the session under `key`, opening it if none is open, and point the current
   * invocation's wide event at it (`session.<name>.{id,key,trace}`). Restarts the idle timer.
   */
  readonly set: (
    key: string,
    fields?: Record<string, unknown>
  ) => Effect.Effect<void, never, OpenSessions<Name>>;
  /** Add the last `fields` and emit the session's wide event now (`session.end: "closed"`). */
  readonly close: (
    key: string,
    fields?: Record<string, unknown>
  ) => Effect.Effect<void, never, OpenSessions<Name>>;
  /** Keeps the idle timers of the open sessions; resumes those stored by an earlier process. */
  readonly layer: Layer.Layer<OpenSessions<Name>, never, IIIWorker>;
}

/**
 * Declare a kind of session. `name` names its wide event and the field invocations point at it
 * with; `idle` is how long a session stays open without a `set` before it is emitted; `maxOpen`
 * caps the sessions one process keeps (default 10 000): past it the least recently touched one
 * is emitted early (`session.end: "evicted"`).
 */
export const defineSession = <const Name extends string>(options: {
  readonly name: Name;
  readonly idle: Duration.Input;
  readonly maxOpen?: number;
}): Session<Name> => {
  const Tag = Context.Service<OpenSessions<Name>>(
    `iii-effect/Session/${options.name}`
  );
  const idle = Duration.fromInputUnsafe(options.idle);
  const maxOpen = options.maxOpen ?? DEFAULT_MAX_OPEN;

  const layer = Layer.effect(
    Tag,
    Effect.gen(function* openSessions() {
      const worker = yield* IIIWorker;
      const store = sessionStore(
        worker,
        `sessions.${worker.name}.${options.name}`
      );
      // The last stored version of each session this process knows: what it swaps against.
      const known = new Map<string, Stored>();
      const timers = yield* FiberMap.make<string>();

      const emit = (session: Stored, end: string) =>
        emitSession(options.name, worker.name, session, end);

      /** Take the session from the store and emit it, unless someone touched it within `idle`. */
      const expire = (key: string): Effect.Effect<void> =>
        Effect.gen(function* expireSession() {
          known.delete(key);
          const taken = yield* store.take(key);
          if (!isStored(taken)) {
            return;
          }
          const quiet = (yield* Clock.currentTimeMillis) - taken.last;
          if (quiet < Duration.toMillis(idle)) {
            // Another copy touched it meanwhile: put it back and wait the rest.
            yield* store.swap(key, undefined, taken);
            yield* schedule(
              key,
              Duration.millis(Duration.toMillis(idle) - quiet)
            );
            return;
          }
          yield* emit(taken, "idle");
        }).pipe(Effect.catch(() => Effect.void));

      const schedule = (key: string, after: Duration.Duration) =>
        FiberMap.run(
          timers,
          key,
          Effect.sleep(after).pipe(Effect.andThen(expire(key)))
        );

      // A process with too many open sessions emits the one touched longest ago.
      const evictIfFull = Effect.gen(function* evict() {
        if (known.size < maxOpen) {
          return;
        }
        let stalest: Stored | undefined;
        for (const session of known.values()) {
          if (stalest === undefined || session.last < stalest.last) {
            stalest = session;
          }
        }
        if (stalest === undefined) {
          return;
        }
        known.delete(stalest.key);
        yield* FiberMap.remove(timers, stalest.key);
        const taken = yield* store.take(stalest.key);
        if (isStored(taken)) {
          yield* emit(taken, "evicted");
        }
      }).pipe(Effect.catch(() => Effect.void));

      // Sessions an earlier process left open: their timers carry on here.
      const startedAt = yield* Clock.currentTimeMillis;
      yield* store.list.pipe(
        Effect.flatMap((stored) =>
          Effect.forEach(
            stored.filter(isStored),
            (session) => {
              known.set(session.key, session);
              const left = Duration.toMillis(idle) - (startedAt - session.last);
              return schedule(session.key, Duration.millis(Math.max(0, left)));
            },
            { discard: true }
          )
        ),
        Effect.catch((error) =>
          Effect.logWarning(
            `open ${options.name} sessions not resumed: ${error.message}`
          )
        )
      );

      const touch = (
        key: string,
        fields: Record<string, unknown>,
        end: "closed" | undefined
      ) =>
        Effect.gen(function* touchSession() {
          const invocation = yield* CurrentInvocation;
          const span = Option.getOrUndefined(
            yield* Effect.option(Effect.currentSpan)
          );
          const at = yield* Clock.currentTimeMillis;
          const visit = {
            at,
            invocation: invocation?.invocationId,
            link:
              span === undefined
                ? undefined
                : { spanId: span.spanId, traceId: span.traceId },
          };
          if (end === "closed") {
            yield* FiberMap.remove(timers, key);
            known.delete(key);
            const taken = yield* store.take(key);
            const base = isStored(taken) ? taken : opened(key, at, randomBytes);
            const last = touched(base, fields, visit);
            yield* emit(last.next, "closed");
            return {
              dropped: last.dropped,
              id: last.next.id,
              trace: last.next.trace,
            };
          }
          if (!known.has(key)) {
            yield* evictIfFull;
          }
          // Compare-and-set against the latest stored version, so two copies lose no write.
          for (let attempt = 0; attempt < 8; attempt += 1) {
            const expected = known.has(key)
              ? known.get(key)
              : yield* store.get(key);
            const base = isStored(expected)
              ? expected
              : opened(key, at, randomBytes);
            const result = touched(base, fields, visit);
            const swap = yield* store.swap(
              key,
              isStored(expected) ? expected : undefined,
              result.next
            );
            if (swap.swapped) {
              known.set(key, result.next);
              yield* schedule(key, idle);
              return {
                dropped: result.dropped,
                id: result.next.id,
                trace: result.next.trace,
              };
            }
            if (isStored(swap.current)) {
              known.set(key, swap.current);
            } else {
              known.delete(key);
            }
          }
          return yield* Effect.fail(
            new Error(`${key}: too many concurrent writes`)
          );
        }).pipe(Effect.catch(noteFailure(options.name, key)));

      return { name: options.name, touch };
    })
  );

  const touch = (
    key: string,
    fields: Record<string, unknown>,
    end: "closed" | undefined
  ) =>
    Effect.gen(function* touchFromInvocation() {
      const sessions = yield* Tag;
      const result = yield* sessions.touch(key, fields, end);
      if (result === undefined) {
        return;
      }
      // Points the invocation's event at the session; a no-op outside an invocation.
      yield* set({
        session: {
          [options.name]: {
            id: result.id,
            key,
            trace: result.trace,
            ...(result.dropped ? { dropped: true } : {}),
          },
        },
      });
    });

  return {
    close: (key, fields = {}) => touch(key, fields, "closed"),
    layer,
    name: options.name,
    set: (key, fields = {}) => touch(key, fields, undefined),
  };
};
