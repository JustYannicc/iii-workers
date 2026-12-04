// Proof on the engine in III_URL: KeyValueStore set, get, modify, size and clear on a state scope,
// the same keys through plain `state::get`, and a PersistedCache entry seen by a second process.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { text } from "node:stream/consumers";

import { Effect, Exit, Layer, Schema } from "effect";
import {
  KeyValueStore,
  Persistable,
  PersistedCache,
  Persistence,
} from "effect/persistence";
import { call, defineFunction, layer as worker } from "iii-effect";
import { stateGet, stateKeys } from "iii-effect/state";

import { layer } from "../src/key-value-store.ts";

const [phase = "first", scopeArgument] = process.argv.slice(2);
const scope = scopeArgument ?? `signalbox-live-key-value-store-${process.pid}`;
const failures: string[] = [];

// Runs this script again as another process; succeeds with what it printed after `RESULT `.
const runScript = (args: readonly string[]) =>
  Effect.tryPromise({
    catch: (error) => error,
    try: async () => {
      const child = spawn(process.execPath, [import.meta.filename, ...args], {
        stdio: ["ignore", "pipe", "inherit"],
      });
      const [stdout] = await Promise.all([
        text(child.stdout),
        once(child, "exit"),
      ]);
      if (child.exitCode !== 0) {
        throw new Error(
          `${String(args[0])} process exited with ${String(child.exitCode)}`
        );
      }
      const line = stdout
        .split("\n")
        .find((each) => each.startsWith("RESULT "));
      return line?.slice("RESULT ".length);
    },
  });

const check = (label: string, ok: boolean, detail = "") => {
  console.log(
    `${ok ? "ok  " : "FAIL"} ${label}${detail === "" ? "" : `: ${detail}`}`
  );
  if (!ok) {
    failures.push(label);
  }
};

const listGroups = defineFunction({
  description: "List the state scopes that hold values.",
  id: "state::list_groups",
  input: Schema.Struct({}),
  output: Schema.Struct({ groups: Schema.Array(Schema.String) }),
});

class Square extends Persistable.Class<{ payload: { readonly n: number } }>()(
  "Square",
  {
    primaryKey: (p) => `square/${p.n}`,
    success: Schema.Finite,
  }
) {}

// The square of 7 through a PersistedCache whose entries live in the scope; counts real lookups.
const cachedSquare = Effect.gen(function* cachedSquare() {
  let lookups = 0;
  const squares = yield* PersistedCache.make(
    (req: Square) =>
      Effect.sync(() => {
        lookups += 1;
        return req.n * req.n;
      }),
    { storeId: "squares", timeToLive: () => "1 hour" }
  );
  const value = yield* squares.get(new Square({ n: 7 }));
  return { lookups, value };
}).pipe(Effect.scoped);

const readResult = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({ lookups: Schema.Finite, value: Schema.Finite })
  )
);

const runSecond = runScript(["second", scope]).pipe(
  Effect.map((payload) =>
    payload === undefined ? undefined : readResult(payload)
  )
);

const first = Effect.gen(function* firstRun() {
  const kv = yield* KeyValueStore.KeyValueStore;
  yield* kv.set("greeting", "hello");
  check("get after set", (yield* kv.get("greeting")) === "hello");
  const modified = yield* kv.modify("greeting", (s) => `${s} world`);
  check("modify", modified === "hello world", String(modified));
  const plain = yield* call(stateGet, { key: "greeting", scope });
  check(
    "state::get reads the same value",
    plain === "hello world",
    JSON.stringify(plain)
  );

  yield* kv.set("bytes", new Uint8Array([1, 2, 3]));
  const bytes = yield* call(stateGet, { key: "bytes", scope });
  console.log(`state::get bytes ${JSON.stringify(bytes)}`);
  check(
    "bytes are tagged in state",
    JSON.stringify(bytes) === '{"$bytes":"AQID"}'
  );
  yield* kv.set("lookalike", "Zm9v");
  check(
    "a base64-looking string stays a string",
    (yield* kv.get("lookalike")) === "Zm9v"
  );

  yield* kv.set("counter", "0");
  yield* Effect.forEach(
    Array.from({ length: 25 }),
    () => kv.modify("counter", (s) => String(Number(s) + 1)),
    { concurrency: 25, discard: true }
  );
  const counter = yield* kv.get("counter");
  check(
    "25 concurrent modify calls end at 25",
    counter === "25",
    String(counter)
  );
  const size = yield* kv.size;
  check("size", size === 4, `${size} keys: ${(yield* kv.keys).join(", ")}`);

  const cached = yield* cachedSquare;
  check(
    "PersistedCache runs the lookup once",
    cached.value === 49 && cached.lookups === 1,
    JSON.stringify(cached)
  );
  const stored = yield* call(stateGet, { key: "squares:square/7", scope });
  console.log(`state::get squares:square/7 ${JSON.stringify(stored)}`);
  const second = yield* runSecond;
  check(
    "a second process gets the cached value without a lookup",
    second?.value === 49 && second?.lookups === 0,
    JSON.stringify(second)
  );
});

// Every key goes, whatever happened above; then the scope should be gone from list_groups too.
const cleanUp = Effect.gen(function* cleanUp() {
  yield* (yield* KeyValueStore.KeyValueStore).clear;
  const { keys } = yield* call(stateKeys, { scope });
  check("clear leaves no key", keys.length === 0, JSON.stringify(keys));
  const { groups } = yield* call(listGroups, {});
  check(
    "the emptied scope is gone from state::list_groups",
    !groups.includes(scope)
  );
});

const live = Persistence.layerKvs.pipe(
  Layer.provideMerge(layer({ scope })),
  Layer.provideMerge(
    worker({
      description: "Live check of iii-effect-adapters/KeyValueStore.",
      name: `signalbox-live-key-value-store-${process.pid}`,
      version: "0.0.0-live",
    })
  )
);

if (phase === "second") {
  const result = await Effect.runPromise(
    cachedSquare.pipe(Effect.provide(live))
  );
  console.log(`RESULT ${JSON.stringify(result)}`);
  process.exit(0);
}

console.log(`scope ${scope}`);
const exit = await Effect.runPromiseExit(
  first.pipe(Effect.ensuring(Effect.orDie(cleanUp)), Effect.provide(live))
);
if (Exit.isFailure(exit)) {
  console.error(exit.cause);
  failures.push("the script failed");
}
console.log(
  failures.length === 0 ? "all checks passed" : `${failures.length} failed`
);
process.exit(failures.length === 0 ? 0 : 1);
