// A handler that succeeded, and whose answer its contract does not take: the caller hears that the
// function ran, and where in the answer it was, never what stood there.
import assert from "node:assert/strict";

import { Effect, Layer, Schema, SchemaGetter } from "effect";
import { test } from "vitest";

import {
  CallFailed,
  call,
  defineFunction,
  implement,
  ranUnwritten,
  serve,
  testLayer,
} from "../src/index.ts";
import type { FunctionSpec } from "../src/index.ts";
import { unwrittenAnswer } from "../src/unwritten-answer.ts";
import { encodeOutput, wireError } from "../src/wire.ts";

const WORDS = "a person's words";
const Row = Schema.Struct({
  count: Schema.Int,
  name: Schema.String.check(
    Schema.makeFilter((name) => name.length < 5 || `${name} is too long`)
  ),
});
const Answer = Schema.Struct({
  by_name: Schema.Record(Schema.String, Row),
  rows: Schema.Array(Row),
});
type Answered = typeof Answer.Type;

const change = defineFunction({
  description: "Changes something and answers what it did.",
  id: "test::change",
  input: Schema.Struct({}),
  output: Answer,
});
const look = defineFunction({ ...change, id: "test::look", readOnly: true });

const fine = { count: 1, name: "ok" };
const FINE: Answered = { by_name: { [WORDS]: fine }, rows: [fine] };
/** How a caller of `spec` hears of this answer. */
const heard = async (
  spec: FunctionSpec<Record<string, never>, Answered, never>,
  answer: Answered
) =>
  await Effect.runPromise(
    Effect.result(call(spec, {})).pipe(
      Effect.provide(
        serve(implement(spec, () => Effect.succeed(answer))).pipe(
          Layer.provideMerge(testLayer())
        )
      )
    )
  );
const failed = async (...asked: Parameters<typeof heard>) => {
  const result = await heard(...asked);
  assert.ok(result._tag === "Failure", "an answer that does not fit");
  assert.ok(result.failure instanceof CallFailed);
  return result.failure;
};

test("the caller hears that it ran, and which field of its answer did not fit", async () => {
  const failure = await failed(change, {
    ...FINE,
    rows: [fine, { ...fine, count: 1.5 }],
  });
  assert.equal(failure.code, "answer_unwritten");
  assert.equal(
    failure.message,
    "test::change ran, and its answer could not be written as its contract has it (at rows[1].count): what it was asked to do may be done, so look before calling it again"
  );
  assert.ok(ranUnwritten(failure));
});

test("a read says that it may be called again", async () => {
  const { code, message } = await failed(look, {
    ...FINE,
    rows: [{ ...fine, count: 1.5 }],
  });
  assert.equal(code, "answer_unwritten");
  assert.equal(
    message,
    "test::look read what it was asked for, and its answer could not be written as its contract has it (at rows[0].count): it only reads, so it may be called again"
  );
});

test("neither the value nor a record's key is in it", async () => {
  // The check of a name quotes the value, and a record's key is as much a person's.
  const all = [
    { ...FINE, rows: [{ ...fine, name: WORDS }] },
    { ...FINE, by_name: { [WORDS]: { ...fine, count: 1.5 } } },
  ];
  const messages = await Promise.all(
    all.map(async (answer) => {
      const { message } = await failed(change, answer);
      return message;
    })
  );
  assert.match(messages[0] ?? "", /\(at rows\[0\]\.name\)/u);
  assert.match(messages[1] ?? "", /\(at by_name\[…\]\.count\)/u);
  for (const message of messages) {
    assert.ok(!message.includes(WORDS), message);
  }
});

test("a number a check names as its place is shown only as a position in a list", async () => {
  const PHONE = 41_791_234_567;
  const Checked = Schema.Struct({
    phone: Schema.Int,
    rows: Schema.Array(Row),
  }).check(
    Schema.makeFilter(({ phone, rows }) => ({
      issue: "bad",
      path: rows.length === 0 ? [phone] : ["rows", phone],
    }))
  );
  const checked = defineFunction({ ...change, output: Checked });
  for (const rows of [[], [fine]]) {
    // oxlint-disable-next-line no-await-in-loop -- one answer after the other
    const exit = await Effect.runPromiseExit(
      encodeOutput(checked, { phone: PHONE, rows })
    );
    assert.ok(exit._tag === "Failure");
    const { message } = wireError(checked, exit.cause, { format: "legacy" });
    assert.match(message, /\[…\]/u);
    assert.ok(!message.includes(String(PHONE)), message);
  }
});

test("an answer that fits is answered, and one that cannot even be read for writing ran too", async () => {
  const good = await heard(change, FINE);
  assert.ok(good._tag === "Success");
  assert.deepEqual(good.success, FINE);
  const Throwing = Schema.String.pipe(
    Schema.decodeTo(Schema.String, {
      decode: SchemaGetter.passthrough(),
      encode: SchemaGetter.transform((): string => {
        throw new Error(WORDS);
      }),
    })
  );
  const thrower = defineFunction({ ...change, output: Throwing });
  const exit = await Effect.runPromiseExit(encodeOutput(thrower, "x"));
  assert.ok(exit._tag === "Failure");
  for (const format of ["legacy", "redacted"] as const) {
    const { message } = wireError(thrower, exit.cause, { format });
    assert.match(message, /"code":"answer_unwritten"/u);
    assert.match(message, /test::change ran, and its answer/u);
    assert.ok(!message.includes(WORDS), message);
  }
});

test("only an answer that could not be written says that the function ran", () => {
  const failing = (code: string) =>
    new CallFailed({ code, functionId: change.id, message: "m" });
  for (const code of ["invocation_failed", "TIMEOUT", "invalid_output"]) {
    assert.equal(ranUnwritten(failing(code)), false, code);
  }
  assert.equal(ranUnwritten({ _tag: "Refused" }), false);
  // The worker's own record of it is a fault, by a name of its own.
  assert.equal(
    unwrittenAnswer(change, undefined, undefined).name,
    "UnwrittenAnswerError"
  );
});
