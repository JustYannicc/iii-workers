import assert from "node:assert/strict";

import type * as Schema from "effect/Schema";
import { test } from "vitest";

import { GO_ON } from "../src/automations/harness.ts";
import type { Message } from "../src/automations/message.ts";
import { readRun } from "../src/automations/transcript.ts";

// Shapes as harness 1.27.2 keeps them, taken from runs on a scratch engine.
const user = (text: string): Message => ({
  content: [{ text, type: "text" }],
  role: "user",
});
const answered = (
  id: string,
  details: Schema.Json,
  more: Partial<Message> = {}
): Message => ({
  content: [{ text: "as text", type: "text" }],
  details,
  function_call_id: id,
  function_id: "a::b",
  is_error: false,
  role: "function_result",
  ...more,
});
const card = answered(
  "ok",
  {
    question_id: "ok",
    questions: [
      {
        header: "Send it?",
        multi_select: false,
        options: [{ label: "Send" }, { label: "Skip" }],
        question: "Send this reply?",
      },
    ],
  },
  { function_id: "harness::ask" }
);

test("each answer is found by its call's id, whatever its type", () => {
  const { question, results } = readRun([
    user("go"),
    answered("mail", { subject: "Hello" }),
    answered("list.0", [1, "two"]),
  ]);
  assert.deepEqual(results.get("mail"), {
    failed: false,
    value: { subject: "Hello" },
  });
  assert.deepEqual(results.get("list.0")?.value, [1, "two"]);
  assert.equal(question, "none");
});

test("a no, an error and an answer too big each fail in words", () => {
  const { results } = readRun([
    answered(
      "no",
      { denied_by: "user", reason: "not today", status: "denied" },
      { is_error: true }
    ),
    answered(
      "bad",
      { error: { code: "invocation_failed", message: "card declined" } },
      { is_error: true }
    ),
    answered("big", {
      result_capped: { max_bytes: 262_144, original_bytes: 300_116 },
    }),
  ]);
  assert.equal(results.get("no")?.message, "It was not allowed: not today");
  assert.equal(results.get("bad")?.message, "card declined");
  assert.match(results.get("big")?.message ?? "", /too big/u);
  assert.deepEqual(results.get("bad")?.value, {
    failed: true,
    message: "card declined",
  });
});

/** What a run reads of a typed failure another worker answered with. */
const travelled = (failure: Schema.Json) =>
  readRun([
    answered(
      "x",
      {
        error: {
          code: "invocation_failed",
          message: `a::b: remote error (invocation_failed): ${JSON.stringify({ failure, "iii-effect": 1, origin: "a::b" })}`,
        },
      },
      { is_error: true }
    ),
  ]).results.get("x")?.message;

test("a typed failure is told in its own words, not as it travelled", () => {
  assert.equal(
    travelled({ _tag: "NotStarted", id: "x", reason: "tooMany" }),
    "NotStarted (tooMany)"
  );
  assert.equal(
    travelled({ _tag: "NeedsPersonApproval", message: "Nobody allowed it." }),
    "Nobody allowed it."
  );
  assert.equal(travelled({ _tag: "ServiceDown" }), "ServiceDown");
});

test("a crash or a refused input is told in words, not as it travelled", () => {
  const { results } = readRun([
    answered(
      "x",
      {
        error: {
          code: "invocation_failed",
          message: `a::b: remote error (invocation_failed): ${JSON.stringify({ error: { code: "invalid_input", message: "Expected a date" }, "iii-effect": 1, origin: "a::b", trace: "0123456789abcdef0123456789abcdef" })}`,
        },
      },
      { is_error: true }
    ),
  ]);
  assert.equal(results.get("x")?.message, "Expected a date");
});

test("a plain error is told without the way it came", () => {
  const { results } = readRun([
    answered(
      "gone",
      {
        error: {
          code: "invocation_failed",
          message: "mail::read: remote error (invocation_failed): no such mail",
        },
      },
      { is_error: true }
    ),
  ]);
  assert.equal(results.get("gone")?.message, "no such mail");
});

const asked: Message = {
  content: [{ id: "ok", type: "function_call" }],
  role: "assistant",
};
const answerAfter = (...said: readonly string[]) =>
  readRun([user("go"), asked, card, ...said.map(user)]).results.get("ok");

test("a question waits until it is answered, and the answer is its result", () => {
  assert.equal(readRun([user("go"), asked, card]).question, "waiting");
  assert.deepEqual(answerAfter("Send it?: Send")?.value, { answer: "Send" });
  assert.deepEqual(answerAfter("Send it?: only after lunch")?.value, {
    answer: "only after lunch",
  });
});

test("an answer typed in the chat counts, since it closes the card too", () => {
  assert.deepEqual(answerAfter("yes, send it")?.value, {
    answer: "yes, send it",
  });
});

test("a question skipped or dismissed ends the run instead of leaving it waiting", () => {
  assert.equal(answerAfter("Send it?: (skipped)")?.failed, true);
  assert.equal(
    answerAfter(
      "I dismissed your question card without answering it:\n- Send it?"
    )?.failed,
    true
  );
  const { question } = readRun([user("go"), asked, card, user(GO_ON)]);
  assert.equal(question, "closed");
});

test("what the harness writes in the person's name is no answer to a question", () => {
  const resumed: Message = {
    ...user("The provider/router ended transiently. Resume."),
    byHarness: true,
  };
  const { question, results } = readRun([
    user("go"),
    asked,
    card,
    user(GO_ON),
    resumed,
  ]);
  assert.equal(question, "closed");
  assert.equal(results.get("ok")?.failed, true);
});

test("a call whose answer was lost is failed, never taken as not made", () => {
  const { results } = readRun([
    user("go"),
    { content: [{ id: "pay", type: "function_call" }], role: "assistant" },
  ]);
  assert.equal(results.get("pay")?.failed, true);
  assert.match(results.get("pay")?.message ?? "", /may have run/u);
});

test("a call is being made until it has its answer, or the run was told to go on without it", () => {
  const made: Message = {
    content: [{ id: "pay", type: "function_call" }],
    role: "assistant",
  };
  assert.equal(readRun([user("go")]).isCalling, false);
  assert.equal(readRun([user("go"), made]).isCalling, true);
  // What the person writes meanwhile changes nothing about it.
  assert.equal(readRun([user("go"), made, user("hello")]).isCalling, true);
  assert.equal(readRun([made, answered("pay", {})]).isCalling, false);
  assert.equal(readRun([made, user("(This run goes on.)")]).isCalling, false);
});

test("an answer that says denied of its own accord is an answer", () => {
  const { results } = readRun([answered("claim", { status: "denied" })]);
  assert.deepEqual(results.get("claim"), {
    failed: false,
    value: { status: "denied" },
  });
});
