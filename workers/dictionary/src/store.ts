// Where the dictionary lives: iii's state worker, scope `dictionary`. The list is one value
// (`list`: its version and entries), changed only through state::compare-and-set, so two
// writers never lose each other's change; how often each word was used is a second value
// (`uses`), so counting a use neither changes the version nor races a person's edit.
import { Buffer } from "node:buffer";

import { Effect, Option } from "effect";
import * as Schema from "effect/Schema";
import { call } from "iii-effect";
import type { CallFailed, IIIWorker } from "iii-effect";
import { stateGet, stateSwap } from "iii-effect/state";

import { DictionaryRefused } from "./contracts.ts";
import {
  EMPTY,
  RecordSchema,
  StoredEntrySchema,
  usesKey,
  UsesSchema,
} from "./entries.ts";
import type { DictionaryRecord, Uses } from "./entries.ts";

export const SCOPE = "dictionary";
const LIST = "list";
const USES = "uses";

/** Lost compare-and-set races a write tolerates before it says the list is busy. */
const ATTEMPTS = 20;

const unavailable = ({ code }: CallFailed) =>
  new DictionaryRefused({
    message:
      code === "function_not_found"
        ? "iii's state worker is not on this engine; the dictionary needs it"
        : `iii's state worker answered ${code}`,
    reason: "unavailable",
  });

/** One stored value: its schema, and what it is before anything was stored. */
interface Slot<V> {
  readonly key: string;
  readonly schema: Schema.Codec<V, V>;
  readonly empty: V;
}

const LIST_SLOT: Slot<DictionaryRecord> = {
  empty: EMPTY,
  key: LIST,
  schema: RecordSchema,
};
const USES_SLOT: Slot<Uses> = { empty: {}, key: USES, schema: UsesSchema };

/**
 * What the state worker answered, as the slot's value: nothing stored is empty, and a value that
 * does not decode is refused, never read as empty, so a write cannot replace a list it cannot read.
 */
const valueOf =
  <V>(slot: Slot<V>) =>
  (
    stored: typeof stateGet.output.Type
  ): Effect.Effect<V, DictionaryRefused> => {
    if (stored === null) {
      return Effect.succeed(slot.empty);
    }
    const decoded = Schema.decodeUnknownOption(slot.schema)(stored);
    return Option.isSome(decoded)
      ? Effect.succeed(decoded.value)
      : Effect.fail(
          new DictionaryRefused({
            message: `the stored ${slot.key} does not read as this version of the worker expects; it is left as it is`,
            reason: "unavailable",
          })
        );
  };

/** The value as stored and as decoded. */
const read = <V>(slot: Slot<V>) =>
  call(stateGet, { key: slot.key, scope: SCOPE }).pipe(
    Effect.mapError(unavailable),
    Effect.flatMap((stored) =>
      valueOf(slot)(stored).pipe(Effect.map((value) => ({ stored, value })))
    )
  );

export const readRecord = read(LIST_SLOT).pipe(
  Effect.map(({ value }) => value)
);
export const readUses = read(USES_SLOT).pipe(Effect.map(({ value }) => value));

/** What a change of a stored value comes to: the new value, and what to answer. */
export interface Changing<V, A> {
  readonly value: V;
  readonly result: A;
}

/**
 * Applies `change` to the slot's value atomically: read, change, compare-and-set against what
 * was read, again on a lost race. A change that leaves it as it was writes nothing.
 */
const modify = <V, A, E>(
  slot: Slot<V>,
  change: (current: V) => Effect.Effect<Changing<V, A>, E>
): Effect.Effect<A, E | DictionaryRefused, IIIWorker> =>
  Effect.gen(function* modifyStored() {
    let { stored, value } = yield* read(slot);
    for (let left = ATTEMPTS; left > 0; left -= 1) {
      const next = yield* change(value);
      if (JSON.stringify(next.value) === JSON.stringify(value)) {
        return next.result;
      }
      const swapped = yield* call(
        stateSwap,
        stored === null
          ? { key: slot.key, scope: SCOPE, value: next.value }
          : { expected: stored, key: slot.key, scope: SCOPE, value: next.value }
      ).pipe(Effect.mapError(unavailable));
      if (swapped.swapped) {
        return next.result;
      }
      stored = swapped.current ?? null;
      value = yield* valueOf(slot)(stored);
    }
    return yield* new DictionaryRefused({
      message:
        "the dictionary was changed by others too often at once; try again",
      reason: "busy",
    });
  });

/** Suggestions that may wait at once: agents and devices cannot grow the one list without end. */
const MOST_SUGGESTIONS = 1000;
/** The most room suggestions may take in the stored list, as JSON: they are read on every call. */
const MOST_SUGGESTED_BYTES = 256 * 1024;

const suggested = (record: DictionaryRecord) =>
  record.entries.filter((entry) => entry.status === "suggested");

/** UTF-8 bytes of the JSON the suggestions are stored as. */
const suggestedBytes = (record: DictionaryRecord) =>
  Buffer.byteLength(JSON.stringify(suggested(record)), "utf-8");

const decodeEntryStrictly = Schema.decodeUnknownOption(StoredEntrySchema);

const tooMuch = (reason: "bad_input" | "full", message: string) =>
  Effect.fail(new DictionaryRefused({ message, reason }));

/**
 * Refuses a list that would break its own limits: an entry past what a word may hold (phrases,
 * languages and `say`, as the contracts bound them), more suggestions than may wait, or more room
 * than suggestions may take. A list already past a limit may shrink, never grow.
 */
const withinLimits = (next: DictionaryRecord, current: DictionaryRecord) => {
  const over = next.entries.find((entry) =>
    Option.isNone(decodeEntryStrictly(entry))
  );
  if (over !== undefined) {
    return tooMuch(
      "bad_input",
      `the entry for ${JSON.stringify(over.word)} would hold more than a word may: at most 50 phrases, 10 languages and 200 characters of say`
    );
  }
  const waiting = suggested(next).length;
  if (waiting > Math.max(MOST_SUGGESTIONS, suggested(current).length)) {
    return tooMuch(
      "full",
      `this would leave ${waiting} suggestions waiting; at most ${MOST_SUGGESTIONS} may wait: approve or reject some first`
    );
  }
  const bytes = suggestedBytes(next);
  return bytes > Math.max(MOST_SUGGESTED_BYTES, suggestedBytes(current))
    ? tooMuch(
        "full",
        `suggestions waiting would take ${Math.ceil(bytes / 1024)} KiB; at most ${MOST_SUGGESTED_BYTES / 1024} KiB may wait: approve or reject some first`
      )
    : Effect.void;
};

/** Changes the list atomically, within its limits. */
export const modifyRecord = <A, E>(
  change: (
    current: DictionaryRecord
  ) => Effect.Effect<Changing<DictionaryRecord, A>, E>
) =>
  modify(LIST_SLOT, (current: DictionaryRecord) =>
    change(current).pipe(
      Effect.tap((next) => withinLimits(next.value, current))
    )
  );

/** Counts a use of each word, now. */
export const countUses = (words: readonly string[], now: string) =>
  modify(USES_SLOT, (current) => {
    const next = new Map(Object.entries(current));
    for (const word of words) {
      const key = usesKey(word);
      next.set(key, {
        last_used_at: now,
        uses: (next.get(key)?.uses ?? 0) + 1,
      });
    }
    return Effect.succeed({
      result: words.length,
      value: Object.fromEntries(next),
    });
  });

/** Forgets the use counts of words the list no longer has. */
export const forgetUses = (words: readonly string[]) =>
  modify(USES_SLOT, (current) => {
    const gone = new Set(words.map(usesKey));
    const value = Object.fromEntries(
      Object.entries(current).filter(([key]) => !gone.has(key))
    );
    return Effect.succeed({ result: words.length, value });
  });
