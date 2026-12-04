import assert from "node:assert/strict";
import { test } from "node:test";

import { Cause, Effect, Exit, Schema } from "effect";

import { InvalidInput } from "../src/errors.ts";
import {
  callFailure,
  defineFunction,
  registration,
  wireError,
} from "../src/fn.ts";

class NameTooLong extends Schema.TaggedError<NameTooLong>()("NameTooLong", {
  max: Schema.Number,
}) {}

const greet = defineFunction({
  description: "Greets the given name.",
  error: NameTooLong,
  id: "test::greet",
  input: Schema.Struct({
    name: Schema.String.annotate({ description: "Who to greet" }),
  }),
  output: Schema.Struct({ at: Schema.Date, message: Schema.String }),
});

// What the SDK gives a caller when a handler threw `error`: code invocation_failed, message prefixed.
const asCaller = (error: Error) =>
  Object.assign(new Error(`invocation_failed: ${error.message}`), {
    code: "invocation_failed",
  });

const failureOf = <E>(effect: Effect.Effect<never, E>) => {
  const exit = Effect.runSyncExit(effect);
  assert.ok(Exit.isFailure(exit));
  const error = Cause.findErrorOption(exit.cause);
  assert.equal(error._tag, "Some");
  return error.value;
};

await test("derives request_format and response_format from the schemas", () => {
  assert.deepEqual(registration(greet), {
    description: "Greets the given name.",
    request_format: {
      additionalProperties: true,
      properties: { name: { description: "Who to greet", type: "string" } },
      required: ["name"],
      type: "object",
    },
    // The response format describes the JSON form: a Date travels as a string.
    response_format: {
      additionalProperties: true,
      properties: { at: { type: "string" }, message: { type: "string" } },
      required: ["at", "message"],
      type: "object",
    },
  });
});

await test("a typed failure reaches the caller as the same typed failure", () => {
  const thrown = wireError(greet, Cause.fail(new NameTooLong({ max: 40 })));
  const failure = failureOf(callFailure(greet, asCaller(thrown)));
  assert.ok(failure instanceof NameTooLong);
  assert.equal(failure.max, 40);
});

await test("invalid input reaches the caller as CallFailed with the reason", () => {
  const thrown = wireError(
    greet,
    Cause.fail(
      new InvalidInput({
        functionId: greet.id,
        message: "invalid input for test::greet: bad",
      })
    )
  );
  const failure = failureOf(callFailure(greet, asCaller(thrown)));
  assert.equal(failure._tag, "CallFailed");
  assert.equal(failure.code, "invocation_failed");
  assert.equal(failure.functionId, "test::greet");
  assert.equal(failure.message, "invalid input for test::greet: bad");
});

await test("a defect reaches the caller as CallFailed with its message", () => {
  const thrown = wireError(greet, Cause.die(new Error("boom")));
  const failure = failureOf(callFailure(greet, asCaller(thrown)));
  assert.equal(failure._tag, "CallFailed");
  assert.equal(failure.message, "boom");
});

await test("an engine error keeps its code", () => {
  const timeout = Object.assign(
    new Error("TIMEOUT: invocation timed out after 10ms"),
    { code: "TIMEOUT" }
  );
  const failure = failureOf(callFailure(greet, timeout));
  assert.equal(failure._tag, "CallFailed");
  assert.equal(failure.code, "TIMEOUT");
  assert.equal(failure.message, "invocation timed out after 10ms");
});
