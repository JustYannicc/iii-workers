// A wide event for a unit wider than one invocation, such as a chat thread: opened under a key by
// the first invocation that touches it, extended by later ones, emitted once when it is closed or
// after an idle time. The session lives in iii's state worker, so a restart continues it under
// the same id and every copy of the worker shares it; how it ends safely with many copies is in
// session-close.ts, what a process keeps of them in session-keeper.ts.
import { Context, Duration, Effect, Layer } from "effect";
import { set } from "evlog/effect";

import type { IIIWorker } from "./service.ts";
import { keepSessions } from "./session-keeper.ts";
import type { Outcome } from "./session-ops.ts";
import type { Amounts } from "./session-record.ts";

/** The default most sessions one process keeps idle timers for; the rest wait for a sweep. */
export const DEFAULT_MAX_OPEN = 10_000;

export interface OpenSessions<Name extends string> {
  readonly name: Name;
  readonly touch: (
    key: string,
    fields: Record<string, unknown>,
    amounts: Amounts,
    close: boolean
  ) => Effect.Effect<Outcome>;
  /** Look through the store for sessions to resume, emit or recover (also runs on its own). */
  readonly sweep: Effect.Effect<void>;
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
  /**
   * Add each number in `amounts` to the session's field at the same path (a running total, such
   * as `{ usage: { tokens: 812 } }`): every copy's additions count, in any order. Restarts the
   * idle timer like `set`.
   */
  readonly add: (
    key: string,
    amounts: Amounts
  ) => Effect.Effect<void, never, OpenSessions<Name>>;
  /** Add the last `fields` and emit the session's wide event now (`session.end: "closed"`). */
  readonly close: (
    key: string,
    fields?: Record<string, unknown>
  ) => Effect.Effect<void, never, OpenSessions<Name>>;
  /** Keeps the idle timers and the store sweep; resumes sessions stored by any process. */
  readonly layer: Layer.Layer<OpenSessions<Name>, never, IIIWorker>;
}

/**
 * Declare a kind of session. `name` names its wide event and the field invocations point at it
 * with; `idle` is how long a session stays open without a touch before it is emitted;
 * `maxOpen` caps the idle timers one process keeps (default 10 000): past it the least recently
 * touched session's timer is dropped, and the store sweep emits that session once it is idle.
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
    keepSessions({ idle, maxOpen, name: options.name }).pipe(
      Effect.map((kept) => ({ name: options.name, ...kept }))
    )
  );

  const touch = (
    key: string,
    fields: Record<string, unknown>,
    amounts: Amounts,
    close: boolean
  ) =>
    Effect.gen(function* touchFromInvocation() {
      const sessions = yield* Tag;
      const outcome = yield* sessions.touch(key, fields, amounts, close);
      // Points the invocation's event at the session; a no-op outside an invocation.
      yield* set({
        session: {
          [options.name]: {
            key,
            ...(outcome.id === undefined
              ? {}
              : { id: outcome.id, trace: outcome.trace }),
            ...(outcome.dropped ? { dropped: true } : {}),
            ...(outcome.error === undefined ? {} : { error: outcome.error }),
          },
        },
      });
    });

  return {
    add: (key, amounts) => touch(key, {}, amounts, false),
    close: (key, fields = {}) => touch(key, fields, {}, true),
    layer,
    name: options.name,
    set: (key, fields = {}) => touch(key, fields, {}, false),
  };
};
