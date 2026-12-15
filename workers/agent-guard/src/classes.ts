// The person's choices for functions agents call, kept in iii's state under the guard's own scope
// and held in memory. They live in state, not in the settings, so a definition that sets the
// guard's settings at every start never wipes what the person chose. Only this worker writes them.
import { Effect, Ref, Schema } from "effect";
import { KeyValueStore } from "effect/persistence";
import { layer as keyValueStore } from "iii-effect-adapters/key-value-store";

import type { Choice } from "./decide.ts";

export const SCOPE = "agent-guard-classes";
export const store = keyValueStore({ scope: SCOPE });

/** A stored choice: the class, and the worker and version it was made for. */
const Stored = Schema.fromJsonString(
  Schema.Struct({
    class: Schema.Literals(["reads", "asks", "never"]),
    worker: Schema.String,
    version: Schema.NullOr(Schema.String),
  })
);
const decodeStored = Schema.decodeUnknownOption(Stored);
const encodeStored = Schema.encodeSync(Stored);

export type ClassesRef = Ref.Ref<ReadonlyMap<string, Choice>>;

/** Every stored choice, by `namespace/id`. A value that does not decode is left out, so it allows nothing. */
export const readClasses = Effect.gen(function* readAll() {
  const kv = yield* KeyValueStore.KeyValueStore;
  const keys = yield* kv.keys;
  const classes = new Map<string, Choice>();
  for (const key of keys) {
    // The rate counters share the scope (src/rates.ts): they are no choice.
    if (key.startsWith("rate/")) {
      continue;
    }
    const stored = decodeStored(yield* kv.get(key));
    if (stored._tag === "Some") {
      classes.set(key, {
        cls: stored.value.class,
        version: stored.value.version ?? undefined,
        worker: stored.value.worker,
      });
    }
  }
  return classes;
});

/** Stores one choice, or forgets it, and puts the result in memory. */
export const setClass = (
  ref: ClassesRef,
  key: string,
  choice: Choice | undefined
) =>
  Effect.gen(function* write() {
    const kv = yield* KeyValueStore.KeyValueStore;
    yield* choice === undefined
      ? kv.remove(key)
      : kv.set(
          key,
          encodeStored({
            class: choice.cls,
            version: choice.version ?? null,
            worker: choice.worker,
          })
        );
    yield* Ref.update(ref, (current) => {
      const next = new Map(current);
      if (choice === undefined) {
        next.delete(key);
      } else {
        next.set(key, choice);
      }
      return next;
    });
  });
