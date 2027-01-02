// The person's choices for functions agents call, kept in iii's state under the guard's own scope
// and held in memory. They live in state, not in the settings, so a definition that sets the
// guard's settings at every start never wipes what the person chose. Only this worker writes them.
import { Effect, Ref, Schema } from "effect";
import { KeyValueStore } from "effect/persistence";
import { layer as keyValueStore } from "iii-effect-adapters/key-value-store";

import type { Choice } from "./decide.ts";
import { validServer } from "./mcp-names.ts";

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

const SERVER = "server/";
/** The server a key holds. A namespace may be called `server` too, but a function's id has a `::`. */
const serverOf = (key: string): string | undefined => {
  const server = key.startsWith(SERVER) ? key.slice(SERVER.length) : "";
  return validServer(server) ? server : undefined;
};
// No class or worker: a guard that only knows function choices ignores this value.
const Hold = Schema.fromJsonString(
  Schema.Struct({ added: Schema.Array(Schema.String) })
);
const decodeHold = Schema.decodeUnknownOption(Hold);
const encodeHold = Schema.encodeSync(Hold);

interface Choices {
  readonly functions: ReadonlyMap<string, Choice>;
  readonly servers: ReadonlyMap<string, readonly string[]> | undefined;
}
export type ClassesRef = Ref.Ref<Choices>;

export const makeClasses = (
  functions: ReadonlyMap<string, Choice> = new Map()
) => Ref.makeUnsafe<Choices>({ functions, servers: undefined });

/** Every stored choice, by `namespace/id`. A value that does not decode is left out, so it allows nothing. */
export const readClasses = Effect.gen(function* readAll() {
  const kv = yield* KeyValueStore.KeyValueStore;
  const keys = yield* kv.keys;
  const functions = new Map<string, Choice>();
  const servers = new Map<string, readonly string[]>();
  for (const key of keys) {
    // The rate counters share the scope (src/rates.ts): they are no choice.
    if (key.startsWith("rate/")) {
      continue;
    }
    const server = serverOf(key);
    if (server !== undefined) {
      const hold = decodeHold(yield* kv.get(key));
      if (hold._tag === "Some") {
        servers.set(server, hold.value.added);
      }
      continue;
    }
    const stored = decodeStored(yield* kv.get(key));
    if (stored._tag === "Some") {
      functions.set(key, {
        cls: stored.value.class,
        version: stored.value.version ?? undefined,
        worker: stored.value.worker,
      });
    }
  }
  return { functions, servers };
});

/** Stores one choice, or forgets it, and puts the result in memory. */
export const setClass = (
  ref: ClassesRef,
  key: string,
  choice: Choice | undefined
) =>
  Effect.gen(function* write() {
    // A clear may name even an unregistered function. It must never erase a server hold.
    if (serverOf(key) !== undefined) {
      return;
    }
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
      const next = new Map(current.functions);
      if (choice === undefined) {
        next.delete(key);
      } else {
        next.set(key, choice);
      }
      return { ...current, functions: next };
    });
  });

/** Remember the lists we changed, even when there were none. Only a release forgets them. */
export const setServer = (
  ref: ClassesRef,
  server: string,
  added: readonly string[] | undefined
) =>
  Effect.gen(function* writeServer() {
    const kv = yield* KeyValueStore.KeyValueStore;
    const key = SERVER + server;
    yield* added === undefined
      ? kv.remove(key)
      : kv.set(key, encodeHold({ added }));
    yield* Ref.update(ref, (current) => {
      const servers = new Map(current.servers);
      if (added === undefined) {
        servers.delete(server);
      } else {
        servers.set(server, added);
      }
      return { ...current, servers };
    });
  });
