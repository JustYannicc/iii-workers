import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { KeyValueStore } from "effect/persistence";
import { CallFailed, testLayer } from "iii-effect";
import { test } from "vitest";

import { store } from "../src/classes.ts";
import { dailyCounts } from "../src/daily-usage.ts";
import { admit } from "../src/rates.ts";

const now = new Date("2026-12-15T12:00:10.000Z");
const engine = store.pipe(
  Layer.provideMerge(testLayer({ name: "agent-guard" }))
);
const registry = new Map(
  ["search::one", "search::two", "search::three", "mail::read"].map((id) => [
    id,
    {
      function_id: id,
      worker: id.split("::")[0] ?? "",
      namespace: "blue",
      description: "",
      version: undefined,
      marks: { calledBy: false, onBehalf: undefined, readOnly: true },
    },
  ])
);

test("daily reads share the admitted counters and respect shadowing without taking a call", async () => {
  const limits = [
    { functions: "blue/search::one", perMinute: 3 },
    { functions: "search::one", perDay: 8 },
    { functions: "search::*", perDay: 5 },
    { functions: "search::*", perDay: 9 },
    { functions: "*", perDay: 20 },
  ];
  await Effect.runPromise(
    Effect.gen(function* daily() {
      const kv = yield* KeyValueStore.KeyValueStore;
      yield* admit(limits, "search::one", "blue", now);
      const qualified = yield* dailyCounts(registry, limits, now);
      assert.deepEqual(
        qualified.counts.map((entry) => entry.functions),
        ["search::*", "*"]
      );
      yield* admit(limits, "search::one", undefined, now);
      yield* admit(limits, "search::two", "blue", now);
      yield* admit(limits, "search::three", "blue", now);
      const keys = yield* kv.keys;
      const answer = yield* dailyCounts(registry, limits, now);
      assert.deepEqual(answer.counts, [
        { functions: "search::one", limit: 8, used: 1, workers: ["search"] },
        { functions: "search::*", limit: 5, used: 2, workers: ["search"] },
        { functions: "*", limit: 20, used: 0, workers: ["mail"] },
      ]);
      assert.equal(answer.resets_at, Date.parse("2026-12-16T00:00:00Z"));
      assert.deepEqual(yield* dailyCounts(registry, limits, now), answer);
      assert.equal(
        (yield* dailyCounts(registry, limits, new Date(answer.resets_at)))
          .counts[0]?.used,
        0
      );
      assert.deepEqual(yield* kv.keys, keys);
      assert.equal(yield* kv.get("rate/day/search::*"), "2026-12-15 2");
    }).pipe(Effect.provide(engine))
  );
});

test("a used shared rule covers a worker that only reaches it without a namespace", async () => {
  const limits = [
    { functions: "blue/search::*", perDay: 5 },
    { functions: "*", perDay: 10 },
  ];
  await Effect.runPromise(
    Effect.gen(function* shared() {
      const before = yield* dailyCounts(registry, limits, now);
      assert.deepEqual(before.counts[1]?.workers, ["mail"]);
      yield* admit(limits, "search::one", undefined, now);
      const after = yield* dailyCounts(registry, limits, now);
      assert.deepEqual(after.counts[1]?.workers.toSorted(), ["mail", "search"]);
      assert.equal(after.counts[1]?.used, 1);
    }).pipe(Effect.provide(engine))
  );
});

test("a failed read cannot establish that a shadowed counter is unused", async () => {
  const unavailable = testLayer({
    name: "agent-guard",
    intercept: ({ functionId }, proceed) =>
      functionId === "state::get"
        ? Effect.fail(
            new CallFailed({
              code: "TIMEOUT",
              functionId,
              message: "state unavailable",
            })
          )
        : proceed,
  });
  const answer = await Effect.runPromise(
    dailyCounts(
      registry,
      [
        { functions: "blue/search::*", perMinute: 1 },
        { functions: "search::*", perDay: 10 },
      ],
      now
    ).pipe(Effect.provide(store.pipe(Layer.provideMerge(unavailable))))
  );
  assert.deepEqual(answer.counts, [
    { functions: "search::*", limit: 10, workers: ["search"], used: null },
  ]);
});
