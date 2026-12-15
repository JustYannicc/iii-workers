// What connect remembers that is not secret: services, accounts and registered OAuth clients, in
// iii's state worker. A collection is one state scope holding values of one schema.
import { Effect, Option, Schema } from "effect";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import {
  stateGet,
  stateKeys,
  stateList,
  stateSet,
  stateSwap,
  stateTake,
} from "iii-effect/state";

// A state call that fails is a defect: without its records the worker can answer nothing
// truthfully, and the engine reports the failed call.
const state = <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
  effect.pipe(Effect.orDie);

/** Typed access to one scope. A stored value that no longer decodes reads as missing. */
/** How often `modify` reads again after another write came first, before it gives up. */
const MAX_SWAPS = 10;

export const collection = <A>(
  scope: string,
  schema: Schema.Codec<A, unknown>
) => {
  const decode = Schema.decodeUnknownOption(schema);
  const encode = Schema.encodeSync(schema);
  return {
    /** Writes the value only if the key holds none (compare-and-set): whether it was written. */
    create: (key: string, value: A) =>
      state(call(stateSwap, { key, scope, value: encode(value) })).pipe(
        Effect.map(({ swapped }) => swapped)
      ),
    get: (key: string) =>
      state(call(stateGet, { key, scope })).pipe(Effect.map(decode)),
    /**
     * Replaces the stored value with what `change` makes of it, only if nobody wrote it meanwhile
     * (compare-and-set against what was read), reading and asking `change` again when somebody
     * did, up to ten times: the value replaced and the new one, when it was written. Nothing
     * stored, a value that no longer decodes, `change` answering none, or ten lost swaps in a row
     * (logged) write nothing.
     */
    modify: (key: string, change: (stored: A) => Option.Option<A>) =>
      Effect.gen(function* modify() {
        for (let attempt = 0; attempt < MAX_SWAPS; attempt += 1) {
          const stored = yield* state(call(stateGet, { key, scope }));
          const before = decode(stored);
          const after = Option.isSome(before)
            ? change(before.value)
            : Option.none<A>();
          if (Option.isNone(before) || Option.isNone(after)) {
            return Option.none<{ readonly before: A; readonly after: A }>();
          }
          const { swapped } = yield* state(
            call(stateSwap, {
              expected: stored,
              key,
              scope,
              value: encode(after.value),
            })
          );
          if (swapped) {
            return Option.some({ after: after.value, before: before.value });
          }
        }
        yield* Effect.logWarning(
          `${scope} ${key} was not changed: ${MAX_SWAPS} writes came first in a row`
        );
        return Option.none<{ readonly before: A; readonly after: A }>();
      }),
    /** The keys stored in the scope. */
    keys: state(call(stateKeys, { scope })).pipe(
      Effect.map(({ keys }) => keys)
    ),
    list: state(call(stateList, { scope })).pipe(
      Effect.map((values) =>
        values.flatMap((value) => Option.toArray(decode(value)))
      )
    ),
    remove: (key: string) =>
      state(call(stateTake, { key, scope })).pipe(Effect.asVoid),
    /**
     * Remove and return: of two takers of the same key, only one gets it. The state worker's
     * delete reads and deletes in two steps, so the value is first swapped for a marker no
     * schema reads, which only one taker can do; that one deletes it.
     */
    take: (key: string) =>
      Effect.gen(function* take() {
        const stored = yield* state(call(stateGet, { key, scope }));
        if (stored === null || stored === undefined) {
          return Option.none<A>();
        }
        const { swapped } = yield* state(
          call(stateSwap, {
            expected: stored,
            key,
            scope,
            value: { taken: true },
          })
        );
        if (!swapped) {
          return Option.none<A>();
        }
        yield* state(call(stateTake, { key, scope }));
        return decode(stored);
      }),
    /**
     * Remove only while the stored value is still one `still` accepts (compare-and-set against what
     * was read, as `take` does): whether it was removed.
     */
    takeIf: (key: string, still: (stored: A) => boolean) =>
      Effect.gen(function* takeIf() {
        const stored = yield* state(call(stateGet, { key, scope }));
        if (!Option.exists(decode(stored), still)) {
          return false;
        }
        const { swapped } = yield* state(
          call(stateSwap, {
            expected: stored,
            key,
            scope,
            value: { taken: true },
          })
        );
        if (swapped) {
          yield* state(call(stateTake, { key, scope }));
        }
        return swapped;
      }),
    set: (key: string, value: A) =>
      state(call(stateSet, { key, scope, value: encode(value) })).pipe(
        Effect.asVoid
      ),
  };
};
