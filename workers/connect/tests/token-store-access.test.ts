// Whether connect may read a secret comes from the store's metadata, never its value: access asks
// secrets::get for the consumers, on the answers the stock secrets worker gave on a scratch engine
// (fixtures/secrets-get-answers.json), and never resolves the secret.
import assert from "node:assert/strict";

import { Effect, Layer, Option, Schema } from "effect";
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

test("which secret is stored under a name is told by when it was made and its fingerprint", async () => {
  const engine = testLayer({
    intercept: ({ functionId, payload }, proceed) =>
      functionId === "secrets::get"
        ? Effect.succeed(ANSWERS.get(decodeAsked(payload).name) ?? null)
        : proceed,
    name: "connect",
  });
  const marks = await Effect.runPromise(
    Effect.gen(function* marked() {
      const tokens = yield* TokenStore;
      return [
        yield* tokens.markOf("PROBE_FOR_ANOTHER"),
        yield* tokens.markOf("PROBE_NOT_THERE"),
      ];
    }).pipe(
      Effect.provide(engineTokenStore.pipe(Layer.provideMerge(engine))),
      Effect.scoped
    )
  );
  assert.deepEqual(marks.map(Option.getOrUndefined), [
    {
      created_at: "2026-12-20T08:09:33.998Z",
      fingerprint: "38a08c9994a4733b",
    },
    undefined,
  ]);
});

test("a secret that names no consumer is one connect may not read", () => {
  assert.equal(accessOf({ consumers: [] }), "forbidden");
  assert.equal(accessOf(null), "absent");
});
