// With payloads off, a failed call leaves its failure's name in the engine's traces and nothing
// else, on the SDK's own span too, while its caller gets the failure whole.
import "../src/private.ts";
import assert from "node:assert/strict";

import { Option, Schema } from "effect";
import { test } from "vitest";

import { failThroughLayer, PERSON, WORDS } from "./failed-spans.ts";

const { answers, exported, records, spans } = await failThroughLayer();
const said = (name: string) =>
  spans.filter((span) => span.name === name).map(({ status }) => status);

test("the caller of a failed call gets every field", () => {
  assert.match(answers.read, /NoteNotFound/u);
  for (const answer of [answers.read, answers.refused, answers.relay]) {
    assert.ok(answer.includes(WORDS), answer);
  }
});

test("the SDK's span names the failure", () => {
  assert.deepEqual(said("execute stand-in::read"), [
    "NoteNotFound",
    "invalid_input",
  ]);
  assert.deepEqual(said("execute stand-in::relay"), ["CallFailed (TIMEOUT)"]);
  assert.deepEqual(said("execute stand-in::crash"), ["invocation_failed"]);
});

test("an answer that could not be written says so to its caller and on the span, and holds no key of it", () => {
  assert.match(answers.unwritten, /answer_unwritten/u);
  assert.match(
    answers.unwritten,
    /ran, and its answer .* \(at \[…\]\.count\)/u
  );
  assert.equal(answers.unwritten.includes(WORDS), false);
  assert.deepEqual(said("execute stand-in::unwritten"), ["answer_unwritten"]);
  // Its record is a fault's, with the same words.
  assert.match(exported, /UnwrittenAnswerError/u);
});

test("its exception event says the name too, without a stack", () => {
  const events = spans
    .filter((span) => span.name === "execute stand-in::read")
    .flatMap(({ exceptions }) => exceptions);
  assert.deepEqual(events, [
    {
      "exception.message": "NoteNotFound",
      "exception.type": "NoteNotFound",
    },
    {
      "exception.message": "invalid_input",
      "exception.type": "invalid_input",
    },
  ]);
});

test("nothing the SDK or the worker sends the engine as a record holds the person's words", () => {
  assert.equal(exported.includes(WORDS), false);
});

test("a tag the contract leaves open is not taken for a name", () => {
  assert.ok(answers.open.includes(PERSON));
  assert.deepEqual(said("execute stand-in::open"), ["Failure"]);
  assert.equal(exported.includes(PERSON), false);
});

test("a code a name was put in stays with the caller", () => {
  assert.ok(answers.pass.includes(PERSON));
  assert.deepEqual(said("execute stand-in::pass"), ["CallFailed"]);
  assert.equal(exported.includes(PERSON), false);
});

test("whatever a handler throws that no contract declares is one word", () => {
  assert.deepEqual(
    new Set(said("execute stand-in::thrown")),
    new Set(["invocation_failed"])
  );
  assert.equal(answers.thrown.includes(WORDS), false);
});

const failed = Schema.decodeUnknownOption(
  Schema.Struct({
    data: Schema.Struct({
      "iii.function": Schema.String,
      "iii.invocation": Schema.String,
      "iii.worker": Schema.Literal("stand-in"),
      outcome: Schema.Literal("failure"),
      timestamp: Schema.String,
    }),
    trace_id: Schema.String,
  })
);

test("an answer names the trace its record is found under, with function, worker and time", () => {
  const kept = records.flatMap((each) => Option.toArray(failed(each)));
  for (const [answer, id] of [
    [answers.read, "stand-in::read"],
    [answers.refused, "stand-in::read"],
    [answers.relay, "stand-in::relay"],
    [answers.crash, "stand-in::crash"],
  ] as const) {
    const found = kept.filter(({ trace_id }) =>
      answer.includes(`"trace\\":\\"${trace_id}\\"`)
    );
    assert.deepEqual(
      found.map(({ data }) => data["iii.function"]),
      [id],
      answer
    );
    assert.ok(Date.parse(found[0]?.data.timestamp ?? "") > 0);
  }
});
