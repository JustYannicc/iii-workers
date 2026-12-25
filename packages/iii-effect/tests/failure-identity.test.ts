/* oxlint-disable max-classes-per-file -- one class for each way a failure is declared. */
// Which names a record may give a failure: the tag its class declares, and nothing set later.
import assert from "node:assert/strict";

import { Data, Schema } from "effect";
import { SqlError, UnknownError } from "effect/sql/SqlError";
import { test } from "vitest";

import { failureIdentity } from "../src/errors.ts";
import { CallFailed } from "../src/index.ts";

class Plain extends Schema.TaggedError<Plain>()("Plain", {}) {}
class Identified extends Schema.TaggedError<Identified>("a/longer/Name")(
  "Identified",
  {}
) {}
class Below extends Identified {}
class OfData extends Data.TaggedError("OfData") {}

const tagOf = (failure: Parameters<typeof failureIdentity>[0]) =>
  failureIdentity(failure).tag;

test("a failure is named by the tag its class declares", () => {
  assert.deepEqual(
    [
      new Plain({}),
      new Identified({}),
      new Below({}),
      new OfData(),
      new SqlError({
        reason: new UnknownError({ cause: new Error("x"), message: "x" }),
      }),
    ].map(tagOf),
    ["Plain", "Identified", "Identified", "OfData", "SqlError"]
  );
});

test("a tag set while the worker runs is not a name", () => {
  const named = { _tag: "Alexandra", name: "Alexandra" };
  for (const failure of [
    named,
    Object.assign(new Error("x"), named),
    Object.assign(new Plain({}), named),
    Object.assign(new OfData(), named),
  ]) {
    assert.equal(tagOf(failure), "Failure");
  }
});

const codeOf = (code: string) =>
  failureIdentity(new CallFailed({ code, functionId: "a::b", message: "x" }))
    .code;

test("a failed call is named with a known code only", () => {
  assert.equal(codeOf("TIMEOUT"), "TIMEOUT");
  assert.equal(codeOf("Alexandra"), "CallFailed");
});
