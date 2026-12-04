// A wide event for a unit wider than one invocation, such as a chat thread: opened under a key by
// the first invocation that touches it, extended by later ones, emitted once when it is closed or
// after an idle time. The session lives in iii's state worker, so a restart continues it under
// the same id. One process writes it: iii allows one live process per worker name. What that
// process keeps is in session-keeper.ts, how it writes one key in session-lane.ts.
import { Context, Duration, Effect, Layer } from "effect";
import { set } from "evlog/effect";

import type { IIIWorker } from "./service.ts";
import { keepSessions } from "./session-keeper.ts";
import type { Outcome } from "./session-keeper.ts";
import type { Amounts } from "./session-record.ts";

export interface OpenSessions<Name extends string> {
  readonly name: Name;
  readonly touch: (
    key: string,
    fields: Record<string, unknown>,
    amounts: Amounts,
    close: boolean
  ) => Effect.Effect<Outcome>;
  /** Load what the store holds that this process does not know yet (also runs on its own). */
  readonly sweep: Effect.Effect<void>;
}

export interface Session<Name extends string> {
  readonly name: Name;
  /**
   * Add `fields` to the session under `key`, opening it if none is open, and point the current
   * invocation's wide event at it (`session.<name>.{id,key,trace}`). Restarts the idle timer.
   * Returns at once: the write is queued and stored in the background.
   */
  readonly set: (
    key: string,
    fields?: Record<string, unknown>
  ) => Effect.Effect<void, never, OpenSessions<Name>>;
  /**
   * Add each number in `amounts` to the session's field at the same path (a running total, such
   * as `{ usage: { tokens: 812 } }`). Restarts the idle timer like `set`.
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
  /** Keeps the sessions of this process: their writes, idle checks, and what a predecessor left. */
  readonly layer: Layer.Layer<OpenSessions<Name>, never, IIIWorker>;
}

/**
 * Declare a kind of session. `name` names its wide event and the field invocations point at it
 * with; `idle` is how long a session stays open without a touch before it is emitted.
 */
export const defineSession = <const Name extends string>(options: {
  readonly name: Name;
  readonly idle: Duration.Input;
}): Session<Name> => {
  const Tag = Context.Service<OpenSessions<Name>>(
    `iii-effect/Session/${options.name}`
  );
  const idle = Duration.fromInputUnsafe(options.idle);

  const layer = Layer.effect(
    Tag,
    keepSessions({ idle, name: options.name }).pipe(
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
