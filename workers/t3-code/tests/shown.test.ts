import assert from "node:assert/strict";

import { Schema } from "effect";
import { test } from "vitest";

import { answerFor, cardFor, isAsking } from "../src/chat/cards.ts";
import {
  entryFromChat,
  isOwnEntry,
  entryOfKey,
  goingOnKey,
  messageFromChat,
  messageKey,
  sessionOf,
  threadOf,
} from "../src/chat/ids.ts";
import { threadsToShow } from "../src/chat/shown.ts";
import { item } from "../src/chat/thread.ts";
import { thread } from "./stand-in.ts";

const NOW = Date.parse("2026-12-23T12:00:00.000Z");
const DAY = 86_400_000;
const LIMITS = { shown_days: 7, shown_threads: 40 };

const threadAt = (id: string, daysAgo: number, more = {}) => ({
  ...thread,
  id,
  lastVisitedAt: null,
  updatedAt: new Date(NOW - daysAgo * DAY).toISOString(),
  ...more,
});

const shown = (rows: readonly ReturnType<typeof threadAt>[]) =>
  threadsToShow(
    {
      projects: new Map(),
      threads: new Map(rows.map((row) => [row.id, row])),
    },
    LIMITS,
    NOW
  ).map(({ id }) => id);

test("every chat and its thread name each other, whichever began", () => {
  for (const id of ["mcp:launch:1", "iii:start", "0b1c", "thread:ü/ä"]) {
    assert.equal(threadOf(sessionOf(id)), id);
  }
  assert.equal(sessionOf(threadOf("s_1")), "s_1");
  assert.equal(entryFromChat(messageFromChat("e_1")), "e_1");
  assert.equal(entryFromChat("web:1"), undefined);
  assert.ok(isOwnEntry(entryOfKey(messageKey("web:1"))));
  assert.ok(isOwnEntry(entryOfKey(goingOnKey("run", "t_1"))));
  assert.ok(!isOwnEntry("e_idem_somebody"));
});

test("300 old threads leave iii's own chats their place", () => {
  const old = Array.from({ length: 300 }, (_, at) =>
    threadAt(`old-${at}`, 8 + at)
  );
  assert.deepEqual(shown(old), []);
  const recent = Array.from({ length: 300 }, (_, at) =>
    threadAt(`recent-${at}`, at / 100)
  );
  const listed = shown([...old, ...recent]);
  assert.equal(listed.length, 40);
  assert.equal(listed[0], "recent-0");
});

test("an old thread is shown once it is opened or worked on in T3", () => {
  const visited = new Date(NOW - 1000).toISOString();
  assert.deepEqual(
    shown([
      threadAt("opened", 90, { lastVisitedAt: visited }),
      threadAt("working", 90, { activeRunId: "run-1" }),
      threadAt("put-aside", 1, {
        settledAt: new Date(NOW).toISOString(),
        settledOverride: "settled",
      }),
      threadAt("untouched", 90),
    ]),
    ["working", "opened"]
  );
});

const readItem = Schema.decodeUnknownSync(item);
const asking = (questions: Parameters<typeof answerFor>[0]) => questions;
const choice = (label: string, value?: string) => ({
  description: label,
  label,
  ...(value === undefined ? undefined : { value }),
});
const question = {
  header: "Colour",
  id: "q-colour",
  options: [choice("Red", "#f00"), choice("Blue")],
  question: "Which colour?",
};
const request = asking({
  id: "item-1",
  ordinal: 1,
  providerTurnId: "turn-1",
  questions: [question],
  requestId: "ask-1",
  runId: "run-1",
  status: "waiting",
  title: null,
  type: "user_input_request",
  updatedAt: "2026-12-23T12:00:00.000Z",
});

const withQuestions = (questions: typeof request.questions) =>
  cardFor({ ...request, questions });

test("a question becomes a card, and the answer is the one T3 expects", () => {
  assert.deepEqual(cardFor(request), [
    {
      header: "Colour",
      multi_select: false,
      options: [{ label: "Red" }, { label: "Blue" }],
      question: "Which colour?",
    },
  ]);
  assert.equal(
    withQuestions([{ ...question, header: "Paint" }])?.[0]?.question,
    "Paint: Which colour?"
  );
  // Part of another word is not the header.
  assert.equal(
    withQuestions([
      { ...question, header: "Prod", question: "Reproduce the import?" },
    ])?.[0]?.question,
    "Prod: Reproduce the import?"
  );
  const answered = (given: Parameters<typeof answerFor>[1][number]) =>
    answerFor(request, [given]);
  assert.deepEqual(answered({ choice: "Red", header: "Colour" }), {
    answers: { "q-colour": "#f00" },
  });
  assert.deepEqual(answered({ header: "Colour", other: "Green" }), {
    answers: { "q-colour": "Green" },
  });
  assert.deepEqual(
    answered({ choices: ["Red", "Blue"], header: "Colour", other: null }),
    { answers: { "q-colour": ["#f00", "Blue"] } }
  );
});

test("a permission has no card, however short it is", () => {
  const permission = readItem({
    ...request,
    prompt: "Run `make`?",
    requestKind: "command",
    type: "approval_request",
  });
  assert.ok(isAsking(permission));
  assert.equal(cardFor(permission), undefined);
});

test("a question has a card only when iii draws all of it", () => {
  const long = `Which? ${"x".repeat(234)}`;
  assert.notEqual(
    withQuestions([
      { ...question, header: "Which", question: long.slice(0, -1) },
    ]),
    undefined
  );
  assert.notEqual(
    withQuestions([
      { ...question, options: [choice("⚠\uFE0F Red"), choice("Blue")] },
    ]),
    undefined
  );
  const other = choice("Blue");
  for (const more of [
    { header: "Which", question: long },
    { question: "May I list the files?\nAnd delete them" },
    { question: "Which\u202E colour" },
    { question: "Which\u3164 colour" },
    { question: "rm 'a  b'?" },
    { question: "Go on? a.md; b.md; c.md; d.md; e.md" },
    { initialAnswer: "Red" },
    { minSelections: 2, multiSelect: true },
    { options: [{ ...choice("Red"), preview: "rm -r build" }, other] },
    { options: [{ ...choice("Red"), description: "a\nb" }, other] },
    { options: [choice("Red\u200B"), other] },
  ]) {
    assert.equal(
      withQuestions([{ ...question, ...more }]),
      undefined,
      JSON.stringify(more).slice(0, 80)
    );
  }
});

test("a question iii's card cannot hold stays in T3", () => {
  assert.equal(withQuestions([{ ...question, options: [] }]), undefined);
  assert.equal(
    withQuestions([
      { ...question, options: [choice("x".repeat(81)), choice("y")] },
    ]),
    undefined
  );
  assert.equal(
    withQuestions(
      Array.from({ length: 5 }, (_, at) => ({
        ...question,
        header: `Q${at}`,
        id: `q-${at}`,
      }))
    ),
    undefined
  );
});
