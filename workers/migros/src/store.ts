// What the worker remembers between calls, in iii's state worker under one scope: checkout
// quotes until they are placed or expire, slot watches, and what the last look saw. A failing
// state worker fails the call (a defect): nothing here may be guessed.
import { Effect, Schema } from "effect";
import { call } from "iii-effect";
import {
  stateGet,
  stateList,
  stateSet,
  stateSwap,
  stateTake,
} from "iii-effect/state";

export const SCOPE = "migros";

const failHard = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.orDie(effect);

/** The value at `key`, decoded; undefined when there is none or it no longer decodes. */
export const load = <
  S extends Schema.Top & { readonly DecodingServices: never },
>(
  key: string,
  schema: S
) =>
  call(stateGet, { key, scope: SCOPE }).pipe(
    failHard,
    Effect.map((stored) =>
      stored === null || stored === undefined
        ? undefined
        : Schema.decodeUnknownOption(schema)(stored).pipe((found) =>
            found._tag === "Some" ? found.value : undefined
          )
    )
  );

export const save = <
  S extends Schema.Top & { readonly EncodingServices: never },
>(
  key: string,
  schema: S,
  value: S["Type"]
) =>
  Schema.encodeEffect(schema)(value).pipe(
    Effect.flatMap((encoded) =>
      call(stateSet, { key, scope: SCOPE, value: encoded })
    ),
    failHard,
    Effect.asVoid
  );

/** Replace what is at `key` only if it is still `expected`, as stored; true when it was. */
export const swap = (key: string, expected: unknown, value: unknown) =>
  call(stateSwap, { expected, key, scope: SCOPE, value }).pipe(
    failHard,
    Effect.map(({ swapped }) => swapped)
  );

/** What is stored at `key`, as stored (no decoding), for a later swap. */
export const raw = (key: string) =>
  call(stateGet, { key, scope: SCOPE }).pipe(failHard);

export const remove = (key: string) =>
  call(stateTake, { key, scope: SCOPE }).pipe(failHard, Effect.asVoid);

/** Every stored value that decodes as `schema` (others in the scope are skipped). */
export const all = <
  S extends Schema.Top & { readonly DecodingServices: never },
>(
  schema: S
) =>
  call(stateList, { scope: SCOPE }).pipe(
    failHard,
    Effect.map((values) =>
      values.flatMap((value) => {
        const found = Schema.decodeUnknownOption(schema)(value);
        return found._tag === "Some" ? [found.value] : [];
      })
    )
  );
