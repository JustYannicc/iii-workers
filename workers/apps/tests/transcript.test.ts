import assert from "node:assert/strict";

import type * as Schema from "effect/Schema";
import { test } from "vitest";

import { readRun } from "../src/automations/transcript.ts";
import type { Message } from "../src/automations/transcript.ts";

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
  const { results, waiting } = readRun([
    user("go"),
    answered("mail", { subject: "Hello" }),
    answered("list.0", [1, "two"]),
  ]);
  assert.deepEqual(results.get("mail"), {
    failed: false,
    value: { subject: "Hello" },
  });
  assert.deepEqual(results.get("list.0")?.value, [1, "two"]);
  assert.equal(waiting, false);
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

test("a question waits until it is answered, and the answer is its result", () => {
  assert.deepEqual(readRun([user("go"), card]), {
    results: new Map(),
    waiting: true,
  });
  const { results, waiting } = readRun([
    user("go"),
    card,
    user("Send it?: Send"),
  ]);
  assert.deepEqual(results.get("ok")?.value, { answer: "Send" });
  assert.equal(waiting, false);
  assert.deepEqual(
    readRun([card, user("Send it?: only after lunch")]).results.get("ok")
      ?.value,
    { answer: "only after lunch" }
  );
  assert.equal(
    readRun([card, user("Send it?: (skipped)")]).results.get("ok")?.failed,
    true
  );
  assert.equal(readRun([card, user("something else")]).waiting, true);
});
