// KeyValueStore on an in-memory state worker: Effect's own suite, the state encoding, atomic
// modify, error mapping, and Persistence/PersistedCache on top with no extra code.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Cause, Effect, Exit, Layer, Option, Predicate, Schema } from "effect";
import { Base64 } from "effect/encoding";
import {
  KeyValueStore,
  Persistable,
  PersistedCache,
  Persistence,
} from "effect/persistence";
import { call, CallFailed, memoryState } from "iii-effect";
import type { MemoryState } from "iii-effect";
import {
  stateGet,
  stateKeys,
  stateSet,
  stateSwap,
  stateTake,
} from "iii-effect/state";

import { layer } from "../src/key-value-store.ts";
import { loseAnswer } from "./support/lost-answer.ts";
import { testWorker } from "./support/test-worker.ts";

const SCOPE = "kvs";

const stores = (state: MemoryState = memoryState()) =>
  layer({ scope: SCOPE }).pipe(Layer.provideMerge(testWorker({ state })));

const run = async <A, E>(
  effect: Effect.Effect<A, E, Layer.Success<ReturnType<typeof stores>>>,
  state?: MemoryState
) => await Effect.runPromise(effect.pipe(Effect.provide(stores(state))));

const kvTest = async (
  name: string,
  body: (
    kv: KeyValueStore.KeyValueStore
  ) => Effect.Effect<void, KeyValueStore.KeyValueStoreError>
) => {
  await test(name, async () => {
    await run(
      Effect.service(KeyValueStore.KeyValueStore).pipe(Effect.flatMap(body))
    );
  });
};

const utf8 = (value: string) => new TextEncoder().encode(value);

// Ported from effect 4.2.0 test/persistence/KeyValueStoreTest.ts.
await kvTest("set, get and size", (kv) =>
  Effect.gen(function* setGetSize() {
    yield* kv.set("key", "value");
    assert.equal(yield* kv.get("key"), "value");
    assert.equal(yield* kv.size, 1);
    yield* kv.set("key", "value-2");
    assert.equal(yield* kv.get("key"), "value-2");
    assert.equal(yield* kv.size, 1);
  })
);

await kvTest("binary values read as base64 and as bytes", (kv) =>
  Effect.gen(function* binary() {
    const bytes = new Uint8Array([0, 42, 255, 128]);
    yield* kv.set("binary", bytes);
    assert.equal(yield* kv.get("binary"), Base64.encode(bytes));
    assert.deepEqual(yield* kv.getUint8Array("binary"), bytes);
  })
);

await kvTest(
  "strings that look like base64 or the bytes tag stay strings",
  (kv) =>
    Effect.gen(function* lookalikes() {
      for (const value of ["Zm9v", '{"$bytes":"AQID"}']) {
        yield* kv.set("string", value);
        assert.equal(yield* kv.get("string"), value);
        assert.deepEqual(yield* kv.getUint8Array("string"), utf8(value));
      }
    })
);

await kvTest("utf8 strings round-trip", (kv) =>
  Effect.gen(function* utf8Strings() {
    const value = "﻿héllo 👋";
    yield* kv.set("utf-8", value);
    assert.equal(yield* kv.get("utf-8"), value);
    assert.deepEqual(yield* kv.getUint8Array("utf-8"), utf8(value));
  })
);

await kvTest("keys, remove and clear", (kv) =>
  Effect.gen(function* keysRemoveClear() {
    assert.deepEqual(yield* kv.keys, []);
    yield* kv.set("a", "1");
    yield* kv.set("b", new Uint8Array([1]));
    assert.deepEqual([...(yield* kv.keys)].toSorted(), ["a", "b"]);
    yield* kv.remove("a");
    assert.equal(yield* kv.get("a"), undefined);
    assert.equal(yield* kv.size, 1);
    yield* kv.clear;
    assert.equal(yield* kv.size, 0);
    assert.equal(yield* kv.isEmpty, true);
    assert.equal(yield* kv.get("b"), undefined);
  })
);

await kvTest("clearPrefix is literal and case-sensitive", (kv) =>
  Effect.gen(function* clearPrefix() {
    for (const prefix of ["literal%", "literal_", "literal!"]) {
      yield* kv.set(prefix, "exact");
      yield* kv.set(`${prefix}tail`, "match");
      yield* kv.set("literalXtail", "unrelated");
      yield* kv.clearPrefix(prefix);
      assert.equal(yield* kv.get(prefix), undefined);
      assert.equal(yield* kv.get(`${prefix}tail`), undefined);
      assert.equal(yield* kv.get("literalXtail"), "unrelated");
    }
    yield* kv.set("scope/one", "match");
    yield* kv.set("SCOPE/two", "unrelated");
    yield* kv.clearPrefix("scope/");
    assert.equal(yield* kv.get("scope/one"), undefined);
    assert.equal(yield* kv.get("SCOPE/two"), "unrelated");
  })
);

await kvTest(
  "clearPrefix clears keys beyond a prefix followed by U+FFFF",
  (kv) =>
    Effect.gen(function* clearPrefixEdge() {
      for (const prefix of ["edge", "edge￿"]) {
        const keys = [prefix, `${prefix}￿`, `${prefix}￿tail`];
        for (const key of keys) {
          yield* kv.set(key, "match");
        }
        yield* kv.set("edgf", "unrelated");
        yield* kv.clearPrefix(prefix);
        for (const key of keys) {
          assert.equal(yield* kv.get(key), undefined);
        }
        assert.equal(yield* kv.get("edgf"), "unrelated");
      }
    })
);

await kvTest("clearing a prefixed view keeps keys outside it", (kv) =>
  Effect.gen(function* prefixedClear() {
    const parent = KeyValueStore.prefix(kv, "parent/");
    const child = KeyValueStore.prefix(parent, "child/");
    yield* child.set("key", "child");
    yield* parent.set("sibling/key", "sibling");
    yield* kv.set("outside", "unrelated");
    yield* child.clear;
    assert.equal(yield* child.get("key"), undefined);
    assert.equal(yield* parent.get("sibling/key"), "sibling");
    assert.equal(yield* kv.get("outside"), "unrelated");
  })
);

// Beyond Effect's suite.
await kvTest("modify and has", (kv) =>
  Effect.gen(function* modify() {
    yield* kv.set("greeting", "hello");
    assert.equal(
      yield* kv.modify("greeting", (s) => `${s} world`),
      "hello world"
    );
    assert.equal(yield* kv.modify("missing", (s) => s), undefined);
    assert.equal(yield* kv.has("missing"), false);
    yield* kv.set("bytes", new Uint8Array([1, 2]));
    assert.deepEqual(
      yield* kv.modifyUint8Array("bytes", (b) => new Uint8Array([...b, 3])),
      new Uint8Array([1, 2, 3])
    );
    assert.deepEqual(
      yield* kv.getUint8Array("bytes"),
      new Uint8Array([1, 2, 3])
    );
  })
);

await kvTest("25 concurrent modify calls on one key end at 25", (kv) =>
  Effect.gen(function* concurrentModify() {
    yield* kv.set("counter", "0");
    yield* Effect.forEach(
      Array.from({ length: 25 }),
      () => kv.modify("counter", (s) => String(Number(s) + 1)),
      { concurrency: 25, discard: true }
    );
    assert.equal(yield* kv.get("counter"), "25");
  })
);

// The in-memory state worker answers at once, so concurrent modify calls never race above; this
// writes between the read and the compare-and-set, as another worker would.
await test("a modify that loses a race starts again from the winner's value", async () => {
  const real = memoryState();
  let swaps = 0;
  const state: MemoryState = (functionId, payload) => {
    if (functionId === stateSwap.id) {
      swaps += 1;
      if (swaps === 1) {
        real(stateSet.id, { key: "counter", scope: SCOPE, value: "10" });
      }
    }
    return real(functionId, payload);
  };
  const result = await run(
    Effect.gen(function* interloper() {
      const kv = yield* KeyValueStore.KeyValueStore;
      yield* kv.set("counter", "0");
      return yield* kv.modify("counter", (s) => String(Number(s) + 1));
    }),
    state
  );
  assert.deepEqual([result, swaps], ["11", 2]);
});

await kvTest("toSchemaStore works on a prefixed view", (kv) =>
  Effect.gen(function* schemaStore() {
    const User = Schema.Struct({ name: Schema.String, visits: Schema.Number });
    const users = KeyValueStore.toSchemaStore(
      KeyValueStore.prefix(kv, "user/"),
      User
    );
    yield* kv.set("other", "x");
    yield* users.set("ada", { name: "Ada", visits: 1 });
    assert.deepEqual(
      yield* users.get("ada"),
      Option.some({ name: "Ada", visits: 1 })
    );
    assert.deepEqual(
      yield* users.modify("ada", (u) => ({ ...u, visits: u.visits + 1 })),
      Option.some({ name: "Ada", visits: 2 })
    );
    assert.equal(yield* users.size, 1);
  }).pipe(Effect.orDie)
);

await test("state::get reads strings as written and bytes tagged", async () => {
  const stored = await run(
    Effect.gen(function* plainState() {
      const kv = yield* KeyValueStore.KeyValueStore;
      yield* kv.set("text", "hello");
      yield* kv.set("bytes", new Uint8Array([1, 2, 3]));
      return {
        bytes: yield* call(stateGet, { key: "bytes", scope: SCOPE }),
        text: yield* call(stateGet, { key: "text", scope: SCOPE }),
      };
    })
  );
  assert.deepEqual(stored, { bytes: { $bytes: "AQID" }, text: "hello" });
});

await test("a structured value another worker wrote reads as its JSON text", async () => {
  const read = await run(
    Effect.gen(function* foreignValue() {
      yield* call(stateSet, { key: "foreign", scope: SCOPE, value: { a: 1 } });
      return yield* (yield* KeyValueStore.KeyValueStore).get("foreign");
    })
  );
  assert.equal(read, '{"a":1}');
});

await test("a key another worker set to null reads as absent but stays in keys and size", async () => {
  const read = await run(
    Effect.gen(function* foreignNull() {
      const kv = yield* KeyValueStore.KeyValueStore;
      yield* kv.set("a", "1");
      yield* call(stateSet, { key: "n", scope: SCOPE, value: null });
      return {
        get: yield* kv.get("n"),
        has: yield* kv.has("n"),
        keys: yield* kv.keys,
        size: yield* kv.size,
      };
    })
  );
  assert.deepEqual(read, {
    get: undefined,
    has: false,
    keys: ["a", "n"],
    size: 2,
  });
});

await test("another worker's object with a $bytes field among others is not read as bytes", async () => {
  const foreign = { $bytes: "AQID", owner: "billing" };
  const read = await run(
    Effect.gen(function* foreignTag() {
      yield* call(stateSet, { key: "foreign", scope: SCOPE, value: foreign });
      const kv = yield* KeyValueStore.KeyValueStore;
      return [yield* kv.get("foreign"), yield* kv.getUint8Array("foreign")];
    })
  );
  assert.deepEqual(read, [
    JSON.stringify(foreign),
    utf8(JSON.stringify(foreign)),
  ]);
});

await test("an engine failure is a KeyValueStoreError with the CallFailed as cause", async () => {
  const exit = await Effect.runPromiseExit(
    Effect.service(KeyValueStore.KeyValueStore).pipe(
      Effect.flatMap((kv) => kv.get("x")),
      Effect.provide(
        layer({ scope: SCOPE }).pipe(
          Layer.provide(testWorker({ state: () => {} }))
        )
      )
    )
  );
  assert.ok(Exit.isFailure(exit));
  const error = Cause.findErrorOption(exit.cause);
  assert.ok(Option.isSome(error));
  assert.ok(error.value instanceof KeyValueStore.KeyValueStoreError);
  assert.equal(error.value.method, "get");
  assert.equal(error.value.key, "x");
  assert.ok(error.value.cause instanceof CallFailed);
  assert.equal(error.value.cause.code, "function_not_found");
});

// A lost answer: the write lands, then the caller sees TIMEOUT. Nothing in the store retries a
// write, so the caller is told it failed while the store holds it.
const afterLostAnswer = async (
  functionId: string,
  body: (
    kv: KeyValueStore.KeyValueStore
  ) => Effect.Effect<unknown, KeyValueStore.KeyValueStoreError>
) => {
  const state = memoryState();
  for (const [key, value] of [
    ["text", "old"],
    ["counter", "1"],
    ["bytes", { $bytes: "AQI=" }],
    ["p/one", "x"],
    ["q/two", "y"],
  ] as const) {
    state(stateSet.id, { key, scope: SCOPE, value });
  }
  const { intercept, seen } = loseAnswer(functionId);
  const exit = await Effect.runPromiseExit(
    Effect.service(KeyValueStore.KeyValueStore).pipe(
      Effect.flatMap(body),
      Effect.provide(
        layer({ scope: SCOPE }).pipe(
          Layer.provide(testWorker({ intercept, state }))
        )
      )
    )
  );
  const error = Exit.isFailure(exit)
    ? Option.getOrUndefined(Cause.findErrorOption(exit.cause))
    : undefined;
  assert.ok(error instanceof KeyValueStore.KeyValueStoreError);
  assert.ok(error.cause instanceof CallFailed);
  assert.equal(error.cause.code, "TIMEOUT");
  const sent = seen.calls.filter((id) => id === functionId).length;
  const stored = (key: string) =>
    state(stateGet.id, { key, scope: SCOPE })?.value;
  const [lostPayload] = seen.lostPayloads;
  const lostKey = Predicate.hasProperty(lostPayload, "key")
    ? lostPayload.key
    : undefined;
  return { lostKey, method: error.method, sent, stored };
};

await test("set, remove and modify whose answer was lost fail, sent once, and the store holds the write", async () => {
  const set = await afterLostAnswer(stateSet.id, (kv) => kv.set("text", "new"));
  assert.deepEqual(
    [set.method, set.sent, set.stored("text")],
    ["set", 1, "new"]
  );
  const removed = await afterLostAnswer(stateTake.id, (kv) =>
    kv.remove("text")
  );
  assert.deepEqual(
    [removed.method, removed.sent, removed.stored("text")],
    ["remove", 1, null]
  );
  const modified = await afterLostAnswer(stateSwap.id, (kv) =>
    kv.modify("counter", (s) => String(Number(s) + 1))
  );
  assert.deepEqual(
    [modified.method, modified.sent, modified.stored("counter")],
    ["modify", 1, "2"]
  );
  const bytes = await afterLostAnswer(stateSwap.id, (kv) =>
    kv.modifyUint8Array("bytes", (b) => new Uint8Array([...b, 3]))
  );
  assert.deepEqual(
    [bytes.method, bytes.sent, bytes.stored("bytes")],
    ["modifyUint8Array", 1, { $bytes: "AQID" }]
  );
});

await test("clear and clearPrefix whose delete answer was lost fail, and that key is gone", async () => {
  const prefix = await afterLostAnswer(stateTake.id, (kv) =>
    kv.clearPrefix("p/")
  );
  assert.deepEqual(
    [
      prefix.method,
      prefix.sent,
      prefix.stored("p/one"),
      prefix.stored("q/two"),
    ],
    ["clearPrefix", 1, null, "y"]
  );
  const all = await afterLostAnswer(stateTake.id, (kv) => kv.clear);
  assert.equal(all.method, "clear");
  // The delete whose answer was lost landed; the failure stops the deletes not yet sent, each
  // sent once.
  const keys = ["text", "counter", "bytes", "p/one", "q/two"];
  const left = keys.filter((key) => all.stored(key) !== null);
  assert.ok(typeof all.lostKey === "string" && keys.includes(all.lostKey));
  assert.equal(all.stored(all.lostKey), null);
  assert.equal(all.sent + left.length, 5);
});

class Square extends Persistable.Class<{ payload: { readonly n: number } }>()(
  "Square",
  {
    primaryKey: (p) => `square/${p.n}`,
    success: Schema.Number,
  }
) {}

await test("PersistedCache through Persistence.layerKvs keeps a value for the next process", async () => {
  const shared = memoryState();
  let lookups = 0;
  const squareOf = Effect.scoped(
    Effect.gen(function* cached() {
      const squares = yield* PersistedCache.make(
        (req: Square) =>
          Effect.sync(() => {
            lookups += 1;
            return req.n * req.n;
          }),
        { storeId: "squares", timeToLive: () => "1 hour" }
      );
      return yield* squares.get(new Square({ n: 7 }));
    })
  );
  // Two separate layers over one state store stand for two runs of a worker.
  const persisted = () =>
    Persistence.layerKvs.pipe(
      Layer.provide(layer({ scope: SCOPE })),
      Layer.provideMerge(testWorker({ state: shared }))
    );
  const first = await Effect.runPromise(
    squareOf.pipe(Effect.provide(persisted()))
  );
  const second = await Effect.runPromise(
    squareOf.pipe(Effect.provide(persisted()))
  );
  assert.deepEqual([first, second, lookups], [49, 49, 1]);
  const stored = await Effect.runPromise(
    call(stateKeys, { scope: SCOPE }).pipe(
      Effect.provide(testWorker({ state: shared }))
    )
  );
  assert.deepEqual(stored.keys, ["squares:square/7"]);
});
