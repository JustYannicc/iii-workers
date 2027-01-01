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

/** A record as read for a decision that may delete something. */
export type Read<A> =
  | { readonly _tag: "absent" }
  | { readonly _tag: "present"; readonly value: A }
  | {
      readonly _tag: "unreadable";
      /** The state worker answered with something that does not decode: asking again changes nothing. */
      readonly damaged: boolean;
    };

/** What was read, for a use that can do without it. */
export const presentIn = <A>(read: Read<A>): A | undefined =>
  read._tag === "present" ? read.value : undefined;

const ABSENT = { _tag: "absent" } as const;
const UNREADABLE = { _tag: "unreadable", damaged: false } as const;
const DAMAGED = { _tag: "unreadable", damaged: true } as const;

/** What a value being removed is swapped for, for the moment until its key goes. */
const TAKEN = { taken: true } as const;
const isTaken = Schema.is(Schema.Struct({ taken: Schema.Literal(true) }));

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
    /** Every key that holds something, a value that no longer decodes included. */
    keys: state(call(stateKeys, { scope })).pipe(
      Effect.map(({ keys }) => keys)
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
          `a record of ${scope} was not changed: ${MAX_SWAPS} writes came first in a row`
        );
        return Option.none<{ readonly before: A; readonly after: A }>();
      }),
    /**
     * What the key holds, for a decision that may delete something: `absent` only when the state
     * worker answered that nothing is stored there, `unreadable` when the call failed or what is
     * stored does not decode, which a missing record must never be taken for.
     */
    read: (key: string) =>
      call(stateGet, { key, scope }).pipe(
        Effect.map((stored): Read<A> => {
          if (stored === null || stored === undefined) {
            return ABSENT;
          }
          const decoded = decode(stored);
          if (Option.isSome(decoded)) {
            return { _tag: "present", value: decoded.value };
          }
          return isTaken(stored) ? UNREADABLE : DAMAGED;
        }),
        // Swallowed on purpose: a read that fails is the unreadable outcome, which removes nothing.
        Effect.orElseSucceed((): Read<A> => UNREADABLE)
      ),
    list: state(call(stateList, { scope })).pipe(
      Effect.map((values) =>
        values.flatMap((value) => Option.toArray(decode(value)))
      )
    ),
    /**
     * All of them, or none when one does not decode: for a decision that may delete something. The
     * marker of one being taken (below) is no record, even if its taker stopped before deleting it.
     */
    whole: state(call(stateList, { scope })).pipe(
      Effect.map((values) =>
        Option.all(
          values
            .filter((value) => !isTaken(value))
            .map((value) => decode(value))
        )
      )
    ),
    /**
     * As `whole`, but one that does not decode is left out where it still reads as `elsewhere`: what
     * says of itself that it is none of those asked about.
     */
    wholeBut: <B>(elsewhere: Schema.Codec<B, unknown>) =>
      state(call(stateList, { scope })).pipe(
        Effect.map((values) =>
          Option.all(
            values
              .filter((value) => !isTaken(value))
              .map((value) => ({ record: decode(value), value }))
              .filter(
                ({ record, value }) =>
                  Option.isSome(record) || !Schema.is(elsewhere)(value)
              )
              .map(({ record }) => record)
          )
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
            value: TAKEN,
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
            value: TAKEN,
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
