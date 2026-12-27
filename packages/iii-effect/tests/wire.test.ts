/* oxlint-disable max-classes-per-file -- two versions of one tagged error, one line each. */
// The failure wire format on its own: what a handler's failure becomes, and what a caller makes of it.
import assert from "node:assert/strict";

import { Cause, Effect, Exit, Schema } from "effect";
import { test } from "vitest";

import { defineFunction, registration } from "../src/contract.ts";
import { CallFailed } from "../src/failures.ts";
import { callFailure } from "../src/wire-call.ts";
import { InvalidInput, wireError } from "../src/wire.ts";

class NameTooLong extends Schema.TaggedError<NameTooLong>()("NameTooLong", {
  max: Schema.Int,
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

// What a caller receives when the handler threw `error`: the SDK keeps only the message.
const received = (error: Error) =>
  new CallFailed({
    code: "invocation_failed",
    functionId: greet.id,
    message: error.message,
  });

const failureOf = <E>(effect: Effect.Effect<never, E>) => {
  const exit = Effect.runSyncExit(effect);
  assert.ok(Exit.isFailure(exit));
  const error = Cause.findErrorOption(exit.cause);
  assert.equal(error._tag, "Some");
  return error.value;
};

test("derives request_format and response_format from the schemas", () => {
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

test("an empty struct is registered as an object, which iii's tools read as typed", () => {
  const ping = defineFunction({
    description: "Answers.",
    id: "test::ping",
    input: Schema.Struct({}),
    output: Schema.Struct({}),
  });
  const form = registration(ping);
  assert.deepEqual(form.request_format, { type: "object" });
  assert.deepEqual(form.response_format, { type: "object" });
});

test("an annotated empty struct keeps its annotations and becomes an object", () => {
  const ping = defineFunction({
    description: "Answers.",
    id: "test::ping",
    input: Schema.Struct({}).annotate({ description: "Nothing" }),
    output: Schema.Struct({}),
  });
  assert.deepEqual(registration(ping).request_format, {
    description: "Nothing",
    type: "object",
  });
});

test("a private contract is registered private, and only then", () => {
  const event = defineFunction({
    description: "Raised when someone was greeted.",
    id: "test::on-greeted",
    input: Schema.Struct({ name: Schema.String }),
    output: Schema.Struct({ name: Schema.String }),
    private: true,
  });
  assert.equal(registration(event).private, true);
  assert.equal("private" in registration(greet), false);
});

test("a contract that is not observable is registered so, and only then", () => {
  const reveal = defineFunction({
    description: "Hands out a credential.",
    id: "test::reveal",
    input: Schema.Struct({ name: Schema.String }),
    observable: false,
    output: Schema.Struct({ value: Schema.String }),
  });
  assert.equal(reveal.observable, false);
  const shown = registration(reveal);
  assert.ok("observable" in shown);
  assert.equal(shown.observable, false);
  // A contract spread into a new one keeps it.
  const kept = registration({ ...reveal, id: "test::reveal2" });
  assert.ok("observable" in kept);
  assert.equal(kept.observable, false);
  assert.equal("observable" in registration(greet), false);
});

test("a typed failure reaches the caller as the same typed failure, without a stack", () => {
  const thrown = wireError(greet, Cause.fail(new NameTooLong({ max: 40 })));
  assert.equal(thrown.stack, undefined);
  const failure = failureOf(callFailure(greet, received(thrown)));
  assert.ok(failure instanceof NameTooLong);
  assert.equal(failure.max, 40);
});

test("invalid input reaches the caller as CallFailed with code invalid_input", () => {
  const thrown = wireError(
    greet,
    Cause.fail(
      new InvalidInput({ message: "invalid input for test::greet: bad" })
    )
  );
  assert.equal(thrown.stack, undefined);
  const failure = failureOf(callFailure(greet, received(thrown)));
  assert.ok(failure instanceof CallFailed);
  assert.equal(failure.code, "invalid_input");
  assert.equal(failure.message, "invalid input for test::greet: bad");
});

test("an interruption reaches the caller as CallFailed with code interrupted", () => {
  const thrown = wireError(greet, Cause.interrupt());
  assert.equal(thrown.stack, undefined);
  const failure = failureOf(callFailure(greet, received(thrown)));
  assert.ok(failure instanceof CallFailed);
  assert.equal(failure.code, "interrupted");
});

test("a defect keeps its stack, without this host's directories", () => {
  const thrown = wireError(greet, Cause.die(new Error("boom")));
  assert.equal(thrown.message, "boom");
  // The frame names this file from the package folder: `at f (tests/…)`, or `at tests/…` for an
  // anonymous function, as Vitest's frames have it.
  assert.match(
    String(thrown.stack),
    /(?:at |\()tests\/wire\.test\.ts:\d+:\d+/u
  );
  assert.ok(!String(thrown.stack).includes(process.cwd()));
  assert.doesNotMatch(String(thrown.stack), /\/Users\/|\/home\//u);
  const failure = failureOf(callFailure(greet, received(thrown)));
  assert.ok(failure instanceof CallFailed);
  assert.equal(failure.code, "invocation_failed");
  assert.equal(failure.message, "boom");
});

test("an engine error keeps its code", () => {
  const timeout = new CallFailed({
    code: "TIMEOUT",
    functionId: greet.id,
    message: "invocation timed out after 10ms",
  });
  const failure = failureOf(callFailure(greet, timeout));
  assert.equal(failure, timeout);
});

test("version skew: a typed failure this contract cannot decode is never passed on as one", () => {
  // The callee's new contract added a field; the caller still has the old one.
  class Renamed extends Schema.TaggedError<Renamed>()("NameTooLong", {
    limit: Schema.Int,
  }) {}
  const newer = defineFunction({ ...greet, error: Renamed });
  const thrown = wireError(newer, Cause.fail(new Renamed({ limit: 40 })));
  const failure = failureOf(callFailure(greet, received(thrown)));
  assert.ok(failure instanceof CallFailed);
  assert.equal(failure.code, "undecodable_failure");
  assert.match(failure.message, /NameTooLong/u);
  assert.ok(!failure.message.startsWith('{"iii-effect"'));
  // The caller dies with it; the next caller up sees a defect, not a typed failure of its own.
  const passedOn = wireError(greet, Cause.die(failure));
  const above = failureOf(callFailure(greet, received(passedOn)));
  assert.ok(above instanceof CallFailed);
  assert.equal(above.code, "invocation_failed");
});

// What a callee that is not on this package (or an older one) does with a failure from its own
// callee: it fails with the message it got.
const passedOnBy = (callee: string, thrown: Error) =>
  new CallFailed({
    code: "invocation_failed",
    functionId: callee,
    message: thrown.message,
  });

// B calls C, C called D: D's contract declares NameTooLong, and so does B's contract for C.
const d = defineFunction({ ...greet, id: "test::d" });
const c = defineFunction({
  ...greet,
  error: Schema.Union([NameTooLong, CallFailed]),
  id: "test::c",
});

test("three hops: D's typed failure passed on raw by C is not C's typed failure", () => {
  const fromD = wireError(d, Cause.fail(new NameTooLong({ max: 1 })));
  const failure = failureOf(callFailure(c, passedOnBy(c.id, fromD)));
  assert.ok(failure instanceof CallFailed);
  assert.equal(failure.code, "invocation_failed");
  assert.equal(failure.functionId, c.id);
  assert.equal(failure.origin, d.id);
  assert.match(
    failure.message,
    /^test::d failed with NameTooLong; test::c passed it on$/u
  );
});

test("three hops: D's invalid input and interruption are named as D's, not C's", () => {
  for (const [cause, code] of [
    [Cause.fail(new InvalidInput({ message: "bad" })), "invalid_input"],
    [Cause.interrupt(), "interrupted"],
  ] as const) {
    const fromD = wireError(d, cause);
    const failure = failureOf(callFailure(c, passedOnBy(c.id, fromD)));
    assert.ok(failure instanceof CallFailed);
    assert.equal(failure.code, "invocation_failed");
    assert.equal(failure.origin, d.id);
    assert.ok(failure.message.startsWith(`test::d ${code}: `));
  }
});

test("three hops: a failure C declares and passes on arrives typed, as C's", () => {
  // C decoded D's failure under D's contract and failed with it, declared in its own.
  const atC = failureOf(
    callFailure(
      d,
      passedOnBy(d.id, wireError(d, Cause.fail(new NameTooLong({ max: 2 }))))
    )
  );
  assert.ok(atC instanceof NameTooLong);
  const fromC = wireError(c, Cause.fail(atC));
  const atB = failureOf(callFailure(c, passedOnBy(c.id, fromC)));
  assert.ok(atB instanceof NameTooLong);
  assert.equal(atB.max, 2);
  // And D timing out reaches B as D's CallFailed, which C declares.
  const timeout = new CallFailed({
    code: "TIMEOUT",
    functionId: d.id,
    message: "slow",
  });
  const passed = failureOf(
    callFailure(c, passedOnBy(c.id, wireError(c, Cause.fail(timeout))))
  );
  assert.ok(passed instanceof CallFailed);
  assert.equal(passed.code, "TIMEOUT");
  assert.equal(passed.functionId, d.id);
});

class TitleLocked extends Schema.TaggedError<TitleLocked>()("TitleLocked", {
  who: Schema.String,
}) {
  /** Known in this process alone: no field of the contract. */
  unsent = "";
  override get message() {
    return `forbidden: ${this.who} may not change this title.${this.unsent}`;
  }
}

const bodyOf = (error: Error) =>
  Schema.decodeUnknownSync(Schema.Record(Schema.String, Schema.Json))(
    JSON.parse(error.message)
  );

test("a declared failure's sentence crosses beside its fields, and says no more than they do", () => {
  const rename = defineFunction({
    ...greet,
    error: Schema.Union([NameTooLong, TitleLocked]),
    id: "test::rename",
  });
  const locked = new TitleLocked({ who: "ada" });
  locked.unsent = " Token abc.";
  const thrown = wireError(rename, Cause.fail(locked));
  assert.deepEqual(bodyOf(thrown), {
    "iii-effect": 1,
    failure: { _tag: "TitleLocked", who: "ada" },
    message: "forbidden: ada may not change this title.",
    origin: rename.id,
  });
  // A caller that knows the contract still gets the class.
  const failure = failureOf(callFailure(rename, received(thrown)));
  assert.ok(failure instanceof TitleLocked);
  assert.equal(failure.who, "ada");

  // One without a sentence has none, and the redacted form never carries it.
  const plain = wireError(rename, Cause.fail(new NameTooLong({ max: 1 })));
  assert.equal("message" in bodyOf(plain), false);
  const redacted = wireError(rename, Cause.fail(locked), {
    format: "redacted",
  });
  assert.doesNotMatch(redacted.message, /ada|title/u);
});

test("a defect whose message is a valid envelope of the called function is still a defect", () => {
  const forged = JSON.stringify({
    "iii-effect": 1,
    origin: greet.id,
    failure: { _tag: "NameTooLong", max: 1 },
  });
  const thrown = wireError(greet, Cause.die(new Error(forged)));
  assert.equal(thrown.message, `defect: ${forged}`);
  const failure = failureOf(callFailure(greet, received(thrown)));
  assert.ok(failure instanceof CallFailed);
  assert.equal(failure.code, "invocation_failed");
  assert.equal(failure.origin, undefined);
});

test("an envelope in a format this caller does not know is not decoded", () => {
  const future = new Error(
    JSON.stringify({
      "iii-effect": 2,
      origin: greet.id,
      failure: { _tag: "NameTooLong", max: 1 },
    })
  );
  const failure = failureOf(callFailure(greet, received(future)));
  assert.ok(failure instanceof CallFailed);
  assert.equal(failure.code, "undecodable_failure");
});

test("a defect's URL, dates and fractions reach the caller intact; host paths do not", () => {
  const message = `fetch https://api.example.com/v1/users failed on 12/04/2026 after 3/4 and/or all retries, reading ${process.cwd()}/config/a b.json`;
  const thrown = wireError(greet, Cause.die(new Error(message)));
  assert.equal(
    thrown.message,
    "fetch https://api.example.com/v1/users failed on 12/04/2026 after 3/4 and/or all retries, reading config/a b.json"
  );
});

test("a defect that cannot be printed still fails the call as itself", () => {
  const throwing = {
    toString() {
      throw new Error("no");
    },
  };
  for (const defect of [Object.create(null) as unknown, throwing]) {
    const thrown = wireError(greet, Cause.die(defect));
    assert.equal(thrown.message, "unprintable object");
  }
});
