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
import { implementDescription, refusalSaid, strayLine } from "../src/index.ts";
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

const sending = <I>(input: WireSchema<I>, refuses?: string) =>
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

test("a check of the input itself counts only for a call without a field too many", async () => {
  const describe = describeContract(sending(closed.check(toOne)));
  assert.throws(
    () =>
      Schema.decodeUnknownSync(describe.input)({
        arguments: { to: "ada, bo" },
      }),
    /name one person at once/u
  );
  assert.deepEqual(
    await answers(describe, [{ subject: "Hi", to: "ada, bo" }]),
    [
      {
        refused: "it takes no field subject",
        summary: 'This will be refused: it takes no field "subject"',
      },
    ]
  );
});

const One = Schema.Struct({ to: Schema.String });
const Copied = Schema.Struct({ cc: Schema.String, to: Schema.String });
/** Holds the line and the describe contract to what the function reads of a call, field by field. */
const readsAlike = <I extends { readonly who: unknown }>(
  struct: Schema.Codec<I, unknown>,
  sent: Schema.JsonObject
) => {
  const made = asked(
    struct,
    ({ who }) => line`Send it to ${exact(JSON.stringify(who))}`
  );
  assert.deepEqual(Schema.decodeUnknownSync(made.input)(sent), sent);
  const read = Schema.decodeUnknownSync(made.described)(sent);
  assert.deepEqual(read, sent);
  assert.equal(
    made.line(read),
    `Send it to ${JSON.stringify(JSON.stringify(sent.who))}`
  );
  const describe = describeContract(sending(takesOnly(struct)));
  assert.deepEqual(
    Schema.decodeUnknownSync(describe.input)({ arguments: sent }),
    { arguments: sent }
  );
};

// What came out of the reading could be taken by the first member as well, and would lose a field there.
test("the line is written from what the function reads, whichever member of a union reads it", () => {
  readsAlike(
    Schema.Struct({
      who: Schema.Union([takesOnly(One), takesOnly(Copied)]),
    }),
    { who: { cc: "eve", to: "ada" } }
  );
  readsAlike(
    Schema.Struct({
      who: Schema.Union([
        Schema.Struct({ n: Schema.FiniteFromString }),
        Schema.Struct({ all: Schema.Boolean, n: Schema.Finite }),
      ]),
    }),
    { who: { all: true, n: 5 } }
  );
});

test("a caller with the describe contract sends what is no JSON by itself", () => {
  const Timed = Schema.Struct({ at: Schema.Date });
  const at = new Date("2026-12-24T09:00:00Z");
  const made = asked(Timed, () => line`Remind you`);
  const describe = describeContract(sending(takesOnly(Timed)));
  const sent = { at: "2026-12-24T09:00:00.000Z" };
  assert.deepEqual(Schema.encodeSync(made.described)({ at }), sent);
  assert.deepEqual(Schema.encodeSync(describe.input)({ arguments: { at } }), {
    arguments: sent,
  });
  assert.deepEqual(Schema.decodeUnknownSync(made.described)(sent), { at });
});

test("a worker that keeps its line beside the contract, or serves the function itself, has the same words", async () => {
  const send = sending(closed);
  const describe = Object.assign(describeContract(send), { line: lineOf });
  assert.deepEqual(
    await toldOtherwise({
      calls: [{ cc: [{ email: "bo" }], to: "ada" }],
      contract: send,
      describe,
    }),
    []
  );
  const read = Schema.decodeUnknownSync(describe.input);
  const { arguments: stray } = read({
    arguments: { subject: "Hi", to: "ada" },
  });
  assert.equal(
    strayLine(stray),
    'This will be refused: it takes no field "subject"'
  );
  assert.equal(refusalSaid(describe, stray), "it takes no field subject");
  const { arguments: plain } = read({ arguments: { to: "ada" } });
  assert.equal(strayLine(plain), undefined);
});

test("one inside another, or read further, is refused by its describe function too, without a line", () => {
  const nested = describeContract(
    sending(takesOnly(Schema.Struct({ mail: closed })))
  );
  assert.throws(
    () =>
      Schema.decodeUnknownSync(nested.input)({
        arguments: { mail: { subject: "Hi", to: "ada" } },
      }),
    /it takes no field subject/u
  );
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
