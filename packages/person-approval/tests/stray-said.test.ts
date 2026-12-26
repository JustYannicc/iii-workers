// A function whose input is `takesOnly` refuses a call with a field too many, whatever the person says.
// Its describe function reads such a call all the same and says so, in the line and to who made the call,
// with nothing more in the worker than the contract. No engine and no gate.
import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import { call, serve, testLayer } from "iii-effect";
import { defineFunction } from "iii-effect/contract";
import type { FunctionSpec, WireSchema } from "iii-effect/contract";
import { test } from "vitest";

import { describeContract, describeId, refusedBy } from "../src/contract.ts";
import { implementDescription } from "../src/index.ts";
import { asked, exact, line, takesOnly } from "../src/line.ts";
import { asTheGateAsks, toldOtherwise } from "../src/testing.ts";

const Mail = Schema.Struct({
  cc: Schema.optionalKey(Schema.Array(Schema.Struct({ email: Schema.String }))),
  to: Schema.String,
});
type Call = typeof Mail.Type;
const closed = takesOnly(Mail);
const toOne = Schema.makeFilter(
  ({ to }: Call) => !to.includes(",") || "name one person at once"
);

const sending = (input: WireSchema<Call>, refuses?: string) =>
  defineFunction({
    approvalDescribe: describeId({ id: "test::send" }),
    description: "Sends it.",
    id: "test::send",
    input,
    onBehalf: "nobody_else",
    output: Schema.Struct({}),
    ...(refuses !== undefined && { refuses }),
  });
const lineOf = ({ cc = [], to }: Call) => `Send it to ${to} and ${cc.length}`;

/** What the describe function answers of each call, as the gate asks it. */
const answers = async (
  describe: ReturnType<typeof describeContract<Call, unknown, unknown>>,
  calls: readonly Schema.Json[]
) =>
  await Effect.runPromise(
    Effect.all(
      calls.map((each) => call(asTheGateAsks(describe), { arguments: each }))
    ).pipe(
      Effect.provide(
        serve(implementDescription(describe, lineOf)).pipe(
          Layer.provideMerge(testLayer())
        )
      )
    )
  );

test("the person reads that a call with a field too many will be refused, and who made it is told", async () => {
  assert.deepEqual(
    await answers(describeContract(sending(closed)), [
      { to: "ada" },
      { subject: "Hi", to: "ada" },
      { cc: [{ email: "bo", name: "Bo" }], to: "ada" },
      { "Dear Ada": true, to: "ada" },
    ]),
    [
      { summary: "Send it to ada and 0" },
      {
        refused: "it takes no field subject",
        summary: 'This will be refused: it takes no field "subject"',
      },
      {
        refused: "it takes no field cc[0].name",
        summary: 'This will be refused: it takes no field "cc[0].name"',
      },
      {
        refused: "it takes no field …",
        summary: 'This will be refused: it takes no field "Dear Ada"',
      },
    ]
  );
});

test("a field too many comes before what the worker's own checks say, as in the function", async () => {
  const send = sending(closed.check(toOne));
  const describe = describeContract(
    { ...send, input: closed },
    refusedBy(send)
  );
  assert.deepEqual(
    await answers(describe, [
      { to: "ada, bo" },
      { subject: "Hi", to: "ada, bo" },
    ]),
    [
      {
        refused: "name one person at once",
        summary: "Send it to ada, bo and 0",
      },
      {
        refused: "it takes no field subject",
        summary: 'This will be refused: it takes no field "subject"',
      },
    ]
  );
  assert.throws(
    () =>
      Schema.decodeUnknownSync(send.input)({ subject: "Hi", to: "ada, bo" }),
    /it takes no field subject/u
  );
});

test("what a check of the input itself refuses is not read, with or without a field too many", () => {
  const describe = describeContract(sending(closed.check(toOne)));
  const read = Schema.decodeUnknownSync(describe.input);
  for (const more of [{}, { subject: "Hi" }]) {
    assert.throws(
      () => read({ arguments: { ...more, to: "ada, bo" } }),
      /name one person at once/u
    );
  }
});

test("a function that always refuses is told why it does, and not of the field", async () => {
  const describe = describeContract(sending(closed, "It is not built yet."));
  assert.deepEqual(await answers(describe, [{ subject: "Hi", to: "ada" }]), [
    {
      refused: "It is not built yet.",
      summary: 'This will be refused: it takes no field "subject"',
    },
  ]);
});

test("exactly the calls with a field too many are said to be refused, at every depth", async () => {
  const send = sending(closed);
  const describe = describeContract(send);
  assert.deepEqual(
    await toldOtherwise({
      calls: [{ cc: [{ email: "bo" }, { email: "cy" }], to: "ada" }],
      contract: send,
      describe,
      lines: async (calls) => {
        const answered = await answers(describe, calls);
        return answered.map(({ summary }) => summary);
      },
    }),
    []
  );
});

test("the describe function is listed with the fields the function takes, and a caller with its contract is read", async () => {
  const send = sending(closed);
  const describe = describeContract(send);
  const plain = describeContract(sending(Mail));
  assert.deepEqual(
    Schema.toJsonSchemaDocument(describe.input).schema,
    Schema.toJsonSchemaDocument(plain.input).schema
  );
  const answered = await Effect.runPromise(
    call(describe, { arguments: { cc: [{ email: "bo" }], to: "ada" } }).pipe(
      Effect.provide(
        serve(implementDescription(describe, lineOf)).pipe(
          Layer.provideMerge(testLayer())
        )
      )
    )
  );
  assert.deepEqual(answered, { summary: "Send it to ada and 1" });
});

test("an input that is not takesOnly is read as it was, and the function's own still refuses", () => {
  const open: FunctionSpec<Call, object, never> = sending(Mail);
  assert.deepEqual(
    Schema.decodeUnknownSync(describeContract(open).input)({
      arguments: { subject: "Hi", to: "ada" },
    }),
    { arguments: { to: "ada" } }
  );
  const send = sending(closed);
  Schema.decodeUnknownSync(describeContract(send).input)({
    arguments: { subject: "Hi", to: "ada" },
  });
  assert.throws(
    () => Schema.decodeUnknownSync(send.input)({ subject: "Hi", to: "ada" }),
    /it takes no field subject/u
  );
});

test("an input that asked made stays the one its line is held to", () => {
  const made = asked(Mail, ({ to }) => line`Send it to ${exact(to)}`);
  assert.doesNotThrow(() =>
    implementDescription(describeContract(sending(made.input)), made.line)
  );
});
