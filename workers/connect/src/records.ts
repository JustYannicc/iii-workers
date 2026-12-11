// What connect remembers that is not secret: services, accounts and registered OAuth clients, in
// iii's state worker. A collection is one state scope holding values of one schema.
import { Effect, Option, Schema } from "effect";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import {
  stateGet,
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
    list: state(call(stateList, { scope })).pipe(
      Effect.map((values) =>
        values.flatMap((value) => Option.toArray(decode(value)))
      )
    ),
    remove: (key: string) =>
      state(call(stateTake, { key, scope })).pipe(Effect.asVoid),
    set: (key: string, value: A) =>
      state(call(stateSet, { key, scope, value: encode(value) })).pipe(
        Effect.asVoid
      ),
  };
};
