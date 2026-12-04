// Effect's `KeyValueStore` on one scope of iii's `state` worker: every worker on the engine that
// uses the same scope sees the same keys, and `state::get` reads them as written.
import { Effect, Layer, Predicate, Result } from "effect";
import { Base64 } from "effect/encoding";
import { KeyValueStore } from "effect/persistence";
import { call } from "iii-effect";
import type { CallFailed, IIIWorker } from "iii-effect";
import {
  stateGet,
  stateKeys,
  stateSet,
  stateSwap,
  stateTake,
} from "iii-effect/state";

/** Where the store keeps its keys. */
export interface Options {
  /** The state scope that holds every key of this store. */
  readonly scope: string;
}

// Strings are stored as JSON strings, so other workers read them as written. Bytes need a tag:
// `get` of bytes is base64 while `getUint8Array` of a string is its UTF-8, never a base64 decode.
const BYTES = "$bytes";

const encoder = new TextEncoder();

const toStored = (value: string | Uint8Array): unknown =>
  typeof value === "string" ? value : { [BYTES]: Base64.encode(value) };

// Only an object whose one key is the tag: another worker's object that merely has a `$bytes`
// field among others stays a structured value.
const taggedBytes = (stored: unknown): string | undefined =>
  Predicate.hasProperty(stored, BYTES) &&
  typeof stored[BYTES] === "string" &&
  Object.keys(stored).length === 1
    ? stored[BYTES]
    : undefined;

// A structured value another worker wrote reads back as its JSON text, so a SchemaStore can decode it.
const asString = (stored: unknown): string =>
  typeof stored === "string"
    ? stored
    : (taggedBytes(stored) ?? JSON.stringify(stored));

const asBytes = (stored: unknown): Uint8Array => {
  const base64 = taggedBytes(stored);
  return base64 === undefined
    ? encoder.encode(asString(stored))
    : Result.getOrElse(Base64.decode(base64), () => encoder.encode(base64));
};

// Lost compare-and-set races `modify` tolerates before it gives up with a KeyValueStoreError.
const MAX_ATTEMPTS = 100;
// `state::delete` calls in flight during `clear` and `clearPrefix`.
const DELETE_CONCURRENCY = 16;

/**
 * A `KeyValueStore` on the state scope `options.scope`. `modify` is atomic per key through
 * `state::compare-and-set`; `clear`, `clearPrefix` and `size` list every key and are not.
 * `keys` and `size` are the state worker's key list: a key another worker set to `null` is in them
 * although `get` and `has` read it as absent, as the state worker does. No write is retried: one
 * that fails without an answer (a `TIMEOUT`) may have been applied, so a `modify` sent again can
 * apply `f` twice, and a `clear` stops at that key with the rest not yet deleted.
 */
export const make = Effect.fnUntraced(function* makeStore(options: Options) {
  const worker = yield* Effect.context<IIIWorker>();
  const { scope } = options;

  // Every engine failure becomes the store's own error; the CallFailed stays as its cause.
  const run = <A>(
    effect: Effect.Effect<A, CallFailed, IIIWorker>,
    method: string,
    key?: string
  ): Effect.Effect<A, KeyValueStore.KeyValueStoreError> =>
    effect.pipe(
      Effect.provide(worker),
      Effect.mapError(
        (cause) =>
          new KeyValueStore.KeyValueStoreError({
            cause,
            message: `${cause.functionId} failed (${cause.code}): ${cause.message}`,
            method,
            ...(key === undefined ? {} : { key }),
          })
      )
    );

  // A stored `null` reads as absent, as the state worker treats it.
  const read = (method: string, key: string) =>
    run(call(stateGet, { key, scope }), method, key);

  const keys = run(call(stateKeys, { scope }), "keys").pipe(
    Effect.map((listed) => listed.keys)
  );

  const removeWhere = (method: string, pick: (key: string) => boolean) =>
    keys.pipe(
      Effect.flatMap((all) =>
        Effect.forEach(
          all.filter((key) => pick(key)),
          (key) => run(call(stateTake, { key, scope }), method, key),
          { concurrency: DELETE_CONCURRENCY, discard: true }
        )
      )
    );

  // Read, apply, compare-and-set against what was read. A lost race returns the value that won,
  // so the next attempt starts from it without another read.
  const modifyWith = <A>(
    method: string,
    key: string,
    decode: (stored: unknown) => A,
    encode: (value: A) => unknown,
    f: (value: A) => A
  ) => {
    const attempt = (
      stored: unknown,
      left: number
    ): Effect.Effect<A | undefined, KeyValueStore.KeyValueStoreError> => {
      if (stored === null) {
        return Effect.succeed(undefined);
      }
      if (left === 0) {
        return Effect.fail(
          new KeyValueStore.KeyValueStoreError({
            key,
            message: `gave up after ${MAX_ATTEMPTS} lost compare-and-set races`,
            method,
          })
        );
      }
      const next = f(decode(stored));
      const swap = call(stateSwap, {
        expected: stored,
        key,
        scope,
        value: encode(next),
      });
      return run(swap, method, key).pipe(
        Effect.flatMap((result) =>
          result.swapped
            ? Effect.succeed(next)
            : attempt(result.current ?? null, left - 1)
        )
      );
    };
    return read(method, key).pipe(
      Effect.flatMap((stored) => attempt(stored, MAX_ATTEMPTS))
    );
  };

  return KeyValueStore.make({
    clear: removeWhere("clear", () => true),
    clearPrefix: (prefix) =>
      removeWhere("clearPrefix", (key) => key.startsWith(prefix)),
    get: (key) =>
      read("get", key).pipe(
        Effect.map((stored) => (stored === null ? undefined : asString(stored)))
      ),
    getUint8Array: (key) =>
      read("getUint8Array", key).pipe(
        Effect.map((stored) => (stored === null ? undefined : asBytes(stored)))
      ),
    has: (key) =>
      read("has", key).pipe(Effect.map((stored) => stored !== null)),
    keys,
    modify: (key, f) =>
      modifyWith("modify", key, asString, (value: string) => value, f),
    modifyUint8Array: (key, f) =>
      modifyWith("modifyUint8Array", key, asBytes, toStored, f),
    remove: (key) =>
      run(call(stateTake, { key, scope }), "remove", key).pipe(Effect.asVoid),
    set: (key, value) =>
      run(
        call(stateSet, { key, scope, value: toStored(value) }),
        "set",
        key
      ).pipe(Effect.asVoid),
    size: keys.pipe(Effect.map((all) => all.length)),
  });
});

/** `KeyValueStore` on one state scope, for `Persistence.layerKvs`, `toSchemaStore` and the rest. */
export const layer = (
  options: Options
): Layer.Layer<KeyValueStore.KeyValueStore, never, IIIWorker> =>
  Layer.effect(KeyValueStore.KeyValueStore)(make(options));
