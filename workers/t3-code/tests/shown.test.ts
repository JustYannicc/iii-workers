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
const asking = (questions: Parameters<typeof cardFor>[0]) => questions;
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

test("a question becomes a card, and the answer is the one T3 expects", () => {
  assert.deepEqual(cardFor(request), [
    {
      header: "Colour",
      multi_select: false,
      options: [{ label: "Red" }, { label: "Blue" }],
      question: "Which colour?",
    },
  ]);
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

/** The card for a permission to run `make`, with `more` of what T3 says about it. */
const allow = (more: Readonly<Record<string, Schema.Json | undefined>>) => {
  const sent = readItem({
    ...request,
    prompt: "Run `make`?",
    requestKind: "command",
    type: "approval_request",
    ...more,
  });
  return isAsking(sent) ? cardFor(sent) : assert.fail("no request");
};

const says = (more: Parameters<typeof allow>[0]) => allow(more)?.[0]?.question;

test("a permission's card says all that T3 says, or there is none", () => {
  assert.equal(
    says({}),
    "May the agent do this?\nRun a command\nIn full: Run `make`?"
  );
  assert.equal(
    says({
      appName: "Notes",
      prompt: "src/app.ts",
      reason: "Dangerous operation not ruled out",
      requestKind: "file-change",
      title: "Edit",
    }),
    "May the agent do this?\nChange a file, asked for by Notes\nAbout: Edit\nWhy it is asked: Dangerous operation not ruled out\nIn full: src/app.ts"
  );
  assert.equal(
    says({ appName: "Notes\nIn full: ls", prompt: "rm -r build" }),
    "May the agent do this?\nRun a command, asked for by Notes In full: ls\nIn full: rm -r build"
  );
  const warned = { decision: "acceptForSession", warning: "For good" };
  const once = { decision: "accept", label: "Allow once" };
  assert.notEqual(says({ options: [once, warned] }), undefined);
  assert.notEqual(says({ prompt: "x".repeat(200) }), undefined);
  for (const more of [
    { prompt: `echo ${"x".repeat(240)} && rm -r build` },
    { prompt: undefined, reason: "It needs to" },
    { prompt: "  " },
    { prompt: "ls \u202E fr- mr" },
    { reason: "x".repeat(240) },
    { requestKind: "something new" },
    { pushHooks: { branch: "main", commands: [], files: ["pre-push"] } },
    { options: [{ ...once, warning: "This cannot be undone" }] },
    { options: [warned] },
  ]) {
    assert.equal(says(more), undefined, JSON.stringify(more).slice(0, 60));
  }
});

test("a question iii's card cannot hold stays in T3", () => {
  assert.ok(request.type === "user_input_request");
  const withQuestions = (questions: typeof request.questions) =>
    cardFor({ ...request, questions });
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
