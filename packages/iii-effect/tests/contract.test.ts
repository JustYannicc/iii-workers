// Contracts and settings refuse schemas whose JSON form admits NaN and ±Infinity.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Schema } from "effect";

import { defineFunction, defineSettings } from "../src/index.ts";

const Ok = Schema.Struct({ amount: Schema.Finite, count: Schema.Int });
// @effect-diagnostics-next-line schemaNumber:off -- Schema.Number is what defineFunction and defineSettings must refuse
const Bad = Schema.Struct({ amount: Schema.Number });
const advice =
  /admits NaN and ±Infinity at .*amount.*use Schema\.Finite, or Schema\.Int/u;

await test("a contract with Schema.Number anywhere is refused, with what to use instead", () => {
  for (const place of ["input", "output", "error"] as const) {
    assert.throws(
      () =>
        defineFunction({
          description: "x",
          id: `test::${place}`,
          input: Ok,
          output: Ok,
          [place]:
            place === "error"
              ? Schema.Struct({
                  _tag: Schema.Literal("E"),
                  // @effect-diagnostics-next-line schemaNumber:off -- Schema.Number is what defineFunction and defineSettings must refuse
                  amount: Schema.Number,
                })
              : Bad,
        }),
      (error: unknown) =>
        error instanceof Error &&
        error.message.startsWith(`test::${place} ${place}:`) &&
        advice.test(error.message)
    );
  }
});

await test("a contract with Schema.Finite and Schema.Int is accepted", () => {
  assert.doesNotThrow(() =>
    defineFunction({ description: "x", id: "test::ok", input: Ok, output: Ok })
  );
});

await test("settings with Schema.Number are refused the same way", () => {
  assert.throws(
    () =>
      defineSettings({
        description: "x",
        schema: Schema.Struct({
          // @effect-diagnostics-next-line schemaNumber:off -- Schema.Number is what defineFunction and defineSettings must refuse
          amount: Schema.Number.pipe(
            Schema.withDecodingDefaultKey(Effect.succeed(1))
          ),
        }),
      }),
    (error: unknown) => error instanceof Error && advice.test(error.message)
  );
  assert.doesNotThrow(() =>
    defineSettings({
      description: "x",
      schema: Schema.Struct({
        amount: Schema.Finite.pipe(
          Schema.withDecodingDefaultKey(Effect.succeed(1))
        ),
      }),
    })
  );
});
