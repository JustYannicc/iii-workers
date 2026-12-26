// `toldOtherwise` finds a call its function refuses and nothing is said of, and has nothing to say where both agree.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { test } from "vitest";

import { describeContract, refusedBy } from "../src/contract.ts";
import { toldOtherwise } from "../src/testing.ts";

const Mail = Schema.Struct({ to: Schema.String });
const send = defineFunction({
  description: "Sends it.",
  id: "test::send",
  input: Mail.check(
    Schema.makeFilter(
      ({ to }) => to.length < 500 || "to is longer than a line has room for"
    ),
    Schema.makeFilter(({ to }) => to.includes("@") || "to has to be an address")
  ),
  onBehalf: "nobody_else",
  output: Schema.Struct({}),
});
const calls = [{ to: "ada@example.com" }];
const describedBy = async (
  whyNot: (call: typeof Mail.Type) => string | undefined
) =>
  await toldOtherwise({
    calls,
    contract: send,
    describe: describeContract({ ...send, input: Mail }, whyNot),
  });

test("an address is tried as a long text that is none as well", async () => {
  assert.deepEqual(await describedBy(refusedBy(send)), []);
  const found = await describedBy(() => {});
  assert.ok(found.length > 0);
  assert.ok(
    found.every((problem) =>
      problem.startsWith("test::send refuses a call that nothing is said of: ")
    )
  );
});
