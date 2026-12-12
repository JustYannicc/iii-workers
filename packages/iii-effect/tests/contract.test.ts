// Contracts and settings refuse schemas whose JSON form admits NaN and ±Infinity, and a contract
// refuses a `refuses` that is not on a spending or sending function.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Schema } from "effect";

import { defineFunction, defineSettings } from "../src/index.ts";
import type { OnBehalf } from "../src/index.ts";
import { viewMetadata } from "../src/view.ts";

const Ok = Schema.Struct({ amount: Schema.Finite, count: Schema.Int });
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

const marked = (fields: {
  readonly onBehalf?: OnBehalf;
  readonly refuses?: string;
}) =>
  defineFunction({
    description: "x",
    id: "test::order",
    input: Ok,
    output: Ok,
    ...fields,
  });

await test("refuses is kept on a spending or sending contract, and stays off the registration", () => {
  for (const onBehalf of ["spends", "sends", "acts_physically"] as const) {
    const spec = marked({ onBehalf, refuses: "Ordering is not built yet" });
    assert.equal(spec.refuses, "Ordering is not built yet");
    // The engine sees what the function does in a person's name, not that its route is missing.
    assert.deepEqual(viewMetadata(spec, "test"), { on_behalf: onBehalf });
  }
  assert.equal(marked({ onBehalf: "nobody_else" }).onBehalf, "nobody_else");
  assert.deepEqual(viewMetadata(marked({ onBehalf: "nobody_else" }), "test"), {
    on_behalf: "nobody_else",
  });
});

await test("refuses without a spend or send, or without a reason, is refused", () => {
  for (const onBehalf of [
    undefined,
    "sends_to_person",
    "nobody_else",
  ] as const) {
    assert.throws(
      () =>
        onBehalf === undefined
          ? marked({ refuses: "Not built" })
          : marked({ onBehalf, refuses: "Not built" }),
      /test::order: refuses is only for a function marked onBehalf: "spends", "sends" or "acts_physically"/u
    );
  }
  assert.throws(
    () => marked({ onBehalf: "spends", refuses: "  " }),
    /test::order: refuses needs the reason/u
  );
});
