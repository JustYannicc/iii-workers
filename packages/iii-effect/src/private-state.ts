// A worker's own scopes in iii's state worker, for what must not get lost and nobody else may touch.
// A claimed scope leaves the public `state::*` functions, and its owner reads and writes it through
// `<worker>::state::*`. Every write here is saved to disk before it is answered (unless the state
// worker is set to keep everything in memory): a public one is acknowledged earlier, and gone if
// the state worker dies before its next save.
import { Effect, Schema } from "effect";

import { call } from "./call.ts";
import type { CallOptions } from "./call.ts";
import { defineFunction } from "./contract.ts";
import { engineName } from "./engine-name.ts";
import { CallFailed } from "./failures.ts";
import { IIIWorker } from "./service.ts";

export const claimNamespace = defineFunction({
  description: "Reserve a private state namespace for the calling worker.",
  id: "state::claim-namespace",
  input: Schema.Struct({
    functions_prefix: Schema.String,
    scopes: Schema.Array(Schema.String),
  }),
  output: Schema.Struct({
    claimed: Schema.Boolean,
    functions: Schema.Array(Schema.String),
    scopes: Schema.Array(Schema.String),
  }),
});

/** The functions the state worker registers for `worker` at its first claim, holding `value`s. */
export const privateAccessors = <A>(
  worker: string,
  value: Schema.Codec<A, unknown>
) => ({
  get: defineFunction({
    description: "Read a key of the worker's private state.",
    id: `${worker}::state::get`,
    input: Schema.Struct({ key: Schema.String, scope: Schema.String }),
    output: Schema.NullishOr(value),
  }),
  list: defineFunction({
    description: "Every value in a scope of the worker's private state.",
    id: `${worker}::state::list`,
    input: Schema.Struct({ scope: Schema.String }),
    output: Schema.Array(Schema.NullOr(value)),
  }),
  swap: defineFunction({
    description:
      "Write a key of the worker's private state if it still holds `expected`, on disk before the answer.",
    id: `${worker}::state::compare-and-set`,
    input: Schema.Struct({
      durable: Schema.Literal(true),
      expected: Schema.optionalKey(value),
      key: Schema.String,
      scope: Schema.String,
      value: Schema.NullOr(value),
    }),
    output: Schema.Struct({
      durable: Schema.Literal(true),
      swapped: Schema.Boolean,
    }),
  }),
});

const failed = (code: string, message: string) =>
  new CallFailed({ code, functionId: claimNamespace.id, message });

/** The code everything here fails with in a worker that runs under another name (`III_WORKER_NAME`). */
export const WORKER_RENAMED = "worker_renamed";

/**
 * The private state of `worker`, its own name, in `scopes`. The accessors exist from the first claim
 * on, also after a restart of either side, so a call that finds none claims and is sent once more.
 * A claim can't be undone. `options` are each call's, such as `timeout`.
 */
export const privateState = (
  worker: string,
  scopes: readonly string[],
  options: Pick<CallOptions, "timeout"> = {}
) => {
  const { get, list, swap } = privateAccessors(worker, Schema.Unknown);
  /** Refused under another name: the accessors may be there already, with another copy's data. */
  const itself = Effect.gen(function* underItsOwnName() {
    if ((yield* engineName(yield* IIIWorker)) !== worker) {
      return yield* failed(
        WORKER_RENAMED,
        `${worker} keeps private state and can't run under another name`
      );
    }
  });
  /**
   * Reserves the scopes, or makes sure that they are. Run it before serving where a worker is not
   * to start without them.
   */
  const claim = Effect.gen(function* reserve() {
    yield* itself;
    const reserved = yield* call(
      claimNamespace,
      { functions_prefix: worker, scopes },
      options
    );
    if (
      !scopes.every((scope) => reserved.scopes.includes(scope)) ||
      ![get, list, swap].every(({ id }) => reserved.functions.includes(id))
    ) {
      return yield* failed(
        "invalid_output",
        `the state worker did not reserve all of ${worker}'s private state`
      );
    }
  });
  const claimed = <A>(send: Effect.Effect<A, CallFailed, IIIWorker>) =>
    itself.pipe(
      Effect.andThen(send),
      Effect.catchIf(
        ({ code }) => code === "function_not_found",
        () => claim.pipe(Effect.andThen(send))
      )
    );
  return {
    claim,
    /** One of the scopes, whose keys hold `value`s: stored as they are, so encoded and decoded are one. */
    scope: <A>(scope: string, value: Schema.Codec<A, A>) => {
      const own = privateAccessors(worker, value);
      return {
        /** What `key` holds; nullish when there is nothing. */
        get: (key: string) => claimed(call(own.get, { key, scope }, options)),
        /** Every value. The state worker before 0.24 keeps a removed key as null, left out here. */
        list: claimed(call(own.list, { scope }, options)).pipe(
          Effect.map((values) =>
            values.flatMap((each) => (each === null ? [] : [each]))
          )
        ),
        /**
         * Writes `next` if `key` still holds `expected`, or nothing where it is left out, and says
         * whether it did. Null removes the key; before 0.24 it stays, and reads as nothing. A
         * failure may have written: read before trying again.
         */
        swap: (key: string, next: A | null, expected?: A) => {
          const write = { durable: true, key, scope, value: next } as const;
          return claimed(
            call(
              own.swap,
              expected === undefined ? write : { ...write, expected },
              options
            )
          ).pipe(Effect.map(({ swapped }) => swapped));
        },
      };
    },
  };
};
