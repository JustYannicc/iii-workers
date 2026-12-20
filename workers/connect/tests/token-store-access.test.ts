// Whether connect may read a secret comes from the store's metadata, never its value: access asks
// secrets::get for the consumers, on the answers the stock secrets worker gave on a scratch engine
// (fixtures/secrets-get-answers.json), and never resolves the secret.
import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import { testLayer } from "iii-effect";
import { test } from "vitest";

import { accessOf, engineTokenStore, TokenStore } from "../src/token-store.ts";
import RECORDED from "./fixtures/secrets-get-answers.json" with { type: "json" };

const ANSWERS = new Map(Object.entries(RECORDED.answers));
const decodeAsked = Schema.decodeUnknownSync(
  Schema.Struct({ name: Schema.String })
);

test("access answers forbidden, readable and absent from secrets::get alone, and never resolves the secret", async () => {
  const asked: string[] = [];
  const engine = testLayer({
    intercept: ({ functionId, payload }, proceed) => {
      asked.push(functionId);
      if (functionId === "secrets::get") {
        return Effect.succeed(ANSWERS.get(decodeAsked(payload).name) ?? null);
      }
      return proceed;
    },
    name: "connect",
  });
  const store = engineTokenStore.pipe(Layer.provideMerge(engine));
  const answered = await Effect.runPromise(
    Effect.gen(function* accessed() {
      const tokens = yield* TokenStore;
      return [
        yield* tokens.access("PROBE_FOR_ANOTHER"),
        yield* tokens.access("PROBE_FOR_CONNECT"),
        yield* tokens.access("PROBE_NOT_THERE"),
      ];
    }).pipe(Effect.provide(store), Effect.scoped)
  );
  assert.deepEqual(answered, ["forbidden", "readable", "absent"]);
  assert.equal(asked.includes("secrets::resolve"), false, asked.join(" "));
  assert.equal(
    asked.filter((id) => id === "secrets::get").length,
    3,
    asked.join(" ")
  );
});

test("a secret that names no consumer is one connect may not read", () => {
  assert.equal(accessOf({ consumers: [] }), "forbidden");
  assert.equal(accessOf(null), "absent");
});
