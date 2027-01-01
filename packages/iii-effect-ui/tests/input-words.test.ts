import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import { AtomRegistry } from "effect/reactivity";
import { implement, serve, testLayer } from "iii-effect";
import { call, IIIWorker } from "iii-effect/client";
import { CallFailed, defineFunction } from "iii-effect/contract";
import { test } from "vitest";

import { action, callNow, PageInputError } from "../src/index.ts";
import { fakeConsole } from "../src/testing.ts";

const spec = {
  description: "Checks a form.",
  id: "form::check",
  output: Schema.Struct({}),
  readOnly: true,
};
const strict = defineFunction({
  ...spec,
  input: Schema.Struct({
    internal_name: Schema.NonEmptyString.check(Schema.isMaxLength(100)),
    initials: Schema.String.check(Schema.isMinLength(2)),
    quantity: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10 })),
    price: Schema.Finite.check(Schema.isGreaterThan(0)),
    discount: Schema.Finite.check(Schema.isLessThanOrEqualTo(5)),
    kind: Schema.Literals(["internal_a", "internal_b"]),
    trimmed: Schema.Trimmed,
    reference: Schema.String.check(Schema.isPattern(/^item-\d+$/u)),
    custom: Schema.String.check(
      Schema.isMinLength(1, { message: "Private detail" })
    ),
  }),
});
const valid = {
  internal_name: "Sample",
  initials: "AB",
  quantity: 1,
  price: 1,
  discount: 0,
  kind: "internal_a",
  reference: "item-1",
  trimmed: "ok",
  custom: "ok",
} as const;

const long = { internal_name: "pasted".repeat(20) };
const tooLong = "That's too long: 100 or less.";
const fallback = "iii couldn't take that. Check what you entered.";

test("a page explains a local refusal before sending anything, while a worker keeps the diagnostic", async () => {
  const console = fakeConsole(() => ({}));
  const registry = console.registry();
  const check = action(strict);
  registry.mount(check);
  const input = { ...valid, ...long };
  registry.set(check, input);
  const failure = await Effect.runPromise(
    Effect.flip(AtomRegistry.getResult(registry, check))
  );
  assert.ok(failure instanceof PageInputError);
  assert.equal(failure.code, "invalid_input");
  assert.equal(failure.message, tooLong);
  assert.deepEqual(console.calls, []);

  const diagnostic = await Effect.runPromise(
    call(strict, input).pipe(Effect.flip, Effect.provide(testLayer()))
  );
  assert.match(
    diagnostic.message,
    /^invalid input for form::check: Expected a value with a length of at most 100/u
  );
  assert.match(diagnostic.message, /internal_name/u);
});

// An older page lets these inputs through. The real worker decodes them and sends its
// failure over the wire, so a change to either side's wording breaks the test.
const older = defineFunction({
  ...spec,
  input: Schema.Record(Schema.String, Schema.Json),
});
const worker = serve(implement(strict, () => Effect.succeed({}))).pipe(
  Layer.provideMerge(testLayer())
);

const throughWorker = () =>
  fakeConsole(
    async (_functionId, payload) =>
      await Effect.runPromise(
        IIIWorker.use(({ invoke }) =>
          invoke({
            dispatch: undefined,
            functionId: strict.id,
            metadata: undefined,
            namespace: undefined,
            payload,
            timeout: undefined,
          })
        ).pipe(Effect.provide(worker))
      )
  );

test.each([
  [long, tooLong],
  [{ internal_name: "" }, "Enter a value."],
  [{ initials: "A" }, "That's too short: 2 or more."],
  [{ price: "private text" }, "Enter a number."],
  [{ quantity: 2.5 }, "Enter a whole number."],
  [{ quantity: 11 }, "Enter a number between 1 and 10."],
  [{ price: 0 }, "Enter a number greater than 0."],
  [{ discount: 7 }, "Enter 5 or less."],
  [{ kind: "unknown" }, "Choose one of the available options."],
  [{ reference: "private text" }, "Check the format and try again."],
  [{ trimmed: " text " }, "Remove spaces at the start and end."],
  [{ custom: "" }, fallback],
] as const)(
  "the worker's refusal of %j reaches the page in plain words",
  async (change, expected) => {
    const console = throughWorker();
    await assert.rejects(
      callNow(console.iii, older, { ...valid, ...change }),
      (failure) =>
        failure instanceof CallFailed &&
        failure.code === "invalid_input" &&
        failure.message === expected
    );
    assert.equal(console.calls.length, 1);
  }
);

test("a forwarded refusal names neither function on the page", async () => {
  const console = throughWorker();
  const proxy = defineFunction({
    ...spec,
    id: "other::check",
    input: older.input,
  });
  await assert.rejects(callNow(console.iii, proxy, { ...valid, ...long }), {
    code: "invocation_failed",
    message: fallback,
  });
});

test("a bare diagnostic drops a reported value and anything after it", async () => {
  const console = fakeConsole(() => {
    throw new Error(
      `invalid input for ${older.id}: Expected number, got "private text"\n  at ["internal_name"]`
    );
  });
  await assert.rejects(callNow(console.iii, older, valid), {
    message: "Enter a number.",
  });
});
