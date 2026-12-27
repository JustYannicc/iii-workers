// Of a call that is refused whatever the person says the describe function answers why, beside the line: never of one that could run, and always of one its input refuses.
import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import { call, implement, serve, testLayer } from "iii-effect";
import { defineFunction } from "iii-effect/contract";
import type { FunctionSpec } from "iii-effect/contract";
import { test } from "vitest";

import {
  describeContract,
  describeId,
  NeedsPersonApproval,
  refusedBy,
} from "../src/contract.ts";
import { implementDescription, refusing } from "../src/index.ts";
import {
  exactList,
  approvalLine,
  asked,
  askedWithTotals,
  cut,
  elseTotals,
  exact,
  line,
  named,
} from "../src/line.ts";

const Invite = Schema.Struct({
  note: Schema.optionalKey(Schema.String),
  to: Schema.Array(Schema.String),
});
type Call = typeof Invite.Type;
const nobody = ({ to }: Call) =>
  to.includes("nobody")
    ? "nobody is not a person\n  you can invite: name one"
    : undefined;
const whole = asked(
  Invite,
  ({ note = "", to }) =>
    approvalLine(line`Invite ${exactList(to)}, saying ${cut(note)}`, {
      account: "work",
    }),
  nobody
);
const counted = askedWithTotals(
  Invite,
  ({ note = "", to }) =>
    elseTotals(line`Invite ${exactList(to)}, saying ${exact(note)}`, {
      always: line`Invite them, saying ${exact(note)}`,
      parts: [named(to, "invited", "invited")],
    }),
  nobody,
  "say less"
);

const inviting = (input: typeof whole.input) =>
  defineFunction({
    approvalDescribe: describeId({ id: "test::invite" }),
    description: "Invites people.",
    error: NeedsPersonApproval,
    id: "test::invite",
    input,
    onBehalf: "sends",
    output: Schema.Struct({}),
  });
const Answer = Schema.Struct({
  refused: Schema.optionalKey(Schema.String),
  summary: Schema.String,
});
/** Either function as a caller without its contract calls it. */
const anyInput = <O>(id: string, output: Schema.Codec<O, unknown>) =>
  defineFunction({ description: "", id, input: Schema.Unknown, output });

/** What the describe function answers of a call, and whether the function takes that call. */
const both = async (
  made: typeof whole,
  payload: Readonly<Record<string, Schema.Json>>,
  says: (input: Call) => string = made.line
) => {
  const invite = inviting(made.input);
  const describe = describeContract({ ...invite, input: made.described });
  const worker = serve(
    implement(invite, () => Effect.succeed({})),
    implementDescription(describe, says)
  ).pipe(Layer.provideMerge(testLayer()));
  return await Effect.runPromise(
    Effect.all({
      answer: call(anyInput(describe.id, Answer), { arguments: payload }),
      ran: Effect.result(call(anyInput(invite.id, Schema.Struct({})), payload)),
    }).pipe(
      Effect.map(({ answer, ran }) => ({
        ...answer,
        isTaken: ran._tag === "Success",
      })),
      Effect.provide(worker)
    )
  );
};

test("a call that can run is told nothing", async () => {
  assert.deepEqual(await both(whole, { note: "Hi", to: ["ada@example.com"] }), {
    isTaken: true,
    summary: 'Invite "ada@example.com", saying "Hi". As account "work"',
  });
});

test("one that no approval helps is told why, on one line, and the person reads the same as before", async () => {
  assert.deepEqual(await both(whole, { to: ["nobody"] }), {
    isTaken: false,
    refused: "nobody is not a person you can invite: name one",
    summary:
      "This will be refused: nobody is not a person\\u000a  you can invite: name one",
  });
  assert.deepEqual(await both(whole, { cc: ["x"], to: ["ada@example.com"] }), {
    isTaken: false,
    refused: "it takes no field cc",
    summary: 'This will be refused: it takes no field "cc"',
  });
});

test("the name of a field that could be somebody's words is told as the function's failure has it", async () => {
  const { refused, summary } = await both(whole, {
    "Dear Ada": true,
    cc: ["x"],
    to: ["ada@example.com"],
  });
  assert.equal(refused, "it takes no field …, cc");
  assert.equal(summary, 'This will be refused: it takes no field "Dear Ada"');
});

test("one whose line has no room is told what to do instead", async () => {
  const to = Array.from({ length: 30 }, (_, at) => `person${at}@example.com`);
  const { refused } = await both(whole, { to });
  assert.equal(
    refused,
    "the person could not read all of what it does in the 256 characters they are shown: do less in one call, or let them do it themselves"
  );
  const fits = await both(counted, { note: "Hi", to });
  assert.equal(fits.refused, undefined);
  const long = await both(counted, { note: "n".repeat(300), to });
  assert.match(long.refused ?? "", /they are shown: say less$/u);
});

test("it is told also where the worker puts its own words around the line", async () => {
  const { refused, summary } = await both(
    whole,
    { to: ["nobody"] },
    (input) => `${input.to.length}: ${whole.line(input)}`
  );
  assert.match(summary, /^1: This will be refused/u);
  assert.match(refused ?? "", /^nobody is not/u);
});

const PEOPLE = ["ada@example.com", "nobody", "b".repeat(120), "c".repeat(200)];
/** Calls of every kind: one or several people, short and long notes, fields it takes and one it does not. */
const CALLS = [0, 1, 2, 3, 4, 40].flatMap((many) =>
  PEOPLE.flatMap((person) =>
    ["", "Hi", "n".repeat(230), "n".repeat(500)].flatMap((note) =>
      [{}, { cc: "x" }].map((more) => ({
        ...more,
        note,
        to: Array.from({ length: many }, (_, at) =>
          at === 0 ? person : `p${at}@example.com`
        ),
      }))
    )
  )
);

test.each([
  ["asked", whole],
  ["askedWithTotals", counted],
])("%s tells it of exactly the calls its function refuses", async (_, made) => {
  const answers = await Promise.all(
    CALLS.map(async (payload) => await both(made, payload))
  );
  assert.deepEqual(
    answers.map(({ refused }) => refused === undefined),
    answers.map(({ isTaken }) => isTaken)
  );
  const told = answers.flatMap(({ refused }) => refused ?? []);
  assert.ok(told.length > 50 && told.length < CALLS.length - 10);
  assert.ok(told.every((why) => why.length <= 256 && !/[\n\r]/u.test(why)));
  // The person reads that it is refused of the same calls.
  assert.deepEqual(
    answers.map(({ summary }) => summary.startsWith("This will be refused")),
    answers.map(({ isTaken }) => !isTaken)
  );
});

class NotOffered extends Schema.TaggedError<NotOffered>()("NotOffered", {}) {}

test("a function that always refuses is told of every call, with its contract's reason", async () => {
  const order = defineFunction({
    approvalDescribe: describeId({ id: "shop::order" }),
    description: "Orders it.",
    error: Schema.Union([NeedsPersonApproval, NotOffered]),
    id: "shop::order",
    input: Schema.Struct({ item: Schema.String }),
    onBehalf: "spends",
    output: Schema.Struct({}),
    refuses: `The shop's checkout is not built yet. ${"More of it. ".repeat(40)}`,
  });
  const describe = describeContract(order);
  const worker = serve(
    implement(
      order,
      refusing(order, () => new NotOffered())
    ),
    implementDescription(describe, ({ item }) => `Order ${item}`)
  ).pipe(Layer.provideMerge(testLayer()));
  const { answer, ran } = await Effect.runPromise(
    Effect.all({
      answer: call(describe, { arguments: { item: "tea" } }),
      ran: Effect.result(call(order, { item: "tea" })),
    }).pipe(Effect.provide(worker))
  );
  assert.equal(ran._tag, "Failure");
  assert.equal(answer.summary, "Order tea");
  assert.match(
    answer.refused ?? "",
    /^The shop's checkout is not built yet\. .*…$/u
  );
  assert.equal(answer.refused?.length, 256);
});

test("nothing is told where only the function itself knows", async () => {
  const send: FunctionSpec<{ readonly to: string }, object, unknown> =
    defineFunction({
      description: "Sends it.",
      error: NeedsPersonApproval,
      id: "test::send",
      input: Schema.Struct({ to: Schema.String }),
      onBehalf: "sends",
      output: Schema.Struct({}),
    });
  const describe = describeContract(send);
  const worker = serve(
    implementDescription(describe, () => "This will be refused: by hand")
  ).pipe(Layer.provideMerge(testLayer()));
  assert.deepEqual(
    await Effect.runPromise(
      call(describe, { arguments: { to: "ada" } }).pipe(Effect.provide(worker))
    ),
    { summary: "This will be refused: by hand" }
  );
});

const whyNot = ({ to }: { readonly to: string }) => {
  if (to === "silent") {
    return " ";
  }
  return to === "nobody" ? "name somebody" : undefined;
};

test("a worker with a line of its own hands over what refuses the call in its input", async () => {
  const send = defineFunction({
    approvalDescribe: describeId({ id: "test::send" }),
    description: "Sends it.",
    error: NeedsPersonApproval,
    id: "test::send",
    input: Schema.Struct({ to: Schema.String }).check(
      Schema.makeFilter((input) => whyNot(input) ?? true)
    ),
    onBehalf: "sends",
    output: Schema.Struct({}),
  });
  const describe = describeContract(
    { ...send, input: Schema.Struct({ to: Schema.String }) },
    whyNot
  );
  const worker = serve(
    implementDescription(describe, ({ to }) => `Send it to ${to}`)
  ).pipe(Layer.provideMerge(testLayer()));
  const answered = async (to: string) =>
    await Effect.runPromise(
      call(describe, { arguments: { to } }).pipe(Effect.provide(worker))
    );
  assert.deepEqual(await answered("ada"), { summary: "Send it to ada" });
  assert.deepEqual(await answered("nobody"), {
    refused: "name somebody",
    summary: "Send it to nobody",
  });
  // A reason that says nothing is none.
  assert.deepEqual(await answered("silent"), { summary: "Send it to silent" });
});

test("a function's own input says why it refuses a call, in the words of its checks", () => {
  const Send = Schema.Struct({
    text: Schema.String,
    to: Schema.Array(Schema.String),
  });
  const send = defineFunction({
    description: "Sends it.",
    id: "test::send",
    input: Send.check(
      Schema.makeFilter(({ to }) => to.length < 2 || "name one person at once"),
      Schema.makeFilter(({ text }) =>
        text === "" ? { issue: "say something", path: ["text"] } : undefined
      )
    ),
    onBehalf: "nobody_else",
    output: Schema.Struct({}),
  });
  const why = refusedBy(send);
  assert.equal(why({ text: "Hi", to: ["ada"] }), undefined);
  assert.equal(
    why({ text: "Hi", to: ["ada", "bo"] }),
    "name one person at once"
  );
  assert.equal(why({ text: "", to: ["ada"] }), "say something");
});
