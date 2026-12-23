import assert from "node:assert/strict";

import { test } from "vitest";

import type { Reset, ResetResult } from "../src/resets-contract.ts";
import {
  dayText,
  outcomeText,
  question,
  refusedText,
  resetText,
  timeText,
  unansweredText,
  unknownText,
} from "../ui/src/resets.ts";

const UNTIL = "2026-12-23T13:46:00Z";
const reset = (fields: Partial<Reset> = {}): Reset => ({
  batches: [{ left: 2, until: UNTIL }],
  left: 2,
  refills: "week",
  ...fields,
});

test("a date is day first and a time has 24 hours, in the reader's time zone", () => {
  assert.equal(dayText(UNTIL, "Europe/Berlin"), "23.12.2026, 14:46");
  assert.equal(dayText(UNTIL, "America/New_York"), "23.12.2026, 08:46");
  assert.equal(timeText("2026-12-23T23:05:00Z", "UTC"), "23:05");
});

test("a line says how many, which limit and until when", () => {
  const until = dayText(UNTIL);
  assert.equal(
    resetText(reset(), "claude"),
    `2 · refills week · until ${until}`
  );
  assert.equal(
    resetText(reset({ refills: "not_stated" }), "claude"),
    `2 · which limits: not stated by Claude · until ${until}`
  );
  assert.equal(
    resetText(
      reset({
        batches: [{ left: 1, until: UNTIL }, { left: 1 }],
        blocked: "paused",
        refills: "both",
      }),
      "codex"
    ),
    `2 · refills 5-hour and week · 1 until ${until}, 1 no end date · paused by OpenAI`
  );
});

test("the question names the account, what it refills, that it is final and what is left", () => {
  assert.deepEqual(question("claude-work", reset(), "claude"), {
    description:
      "It refills the weekly limit now. This cannot be undone. Left afterwards: 1.",
    title: "Use a limit reset on claude-work?",
  });
  const last = question(
    "codex-main",
    reset({
      left: 1,
      refills: "not_stated",
      says: "Reset your current usage limits",
    }),
    "codex"
  );
  assert.equal(
    last.description,
    "OpenAI does not state which limits it refills. It says: “Reset your current usage limits”. This cannot be undone. Left afterwards: none."
  );
});

test("only an answer that settles it says nothing was used", () => {
  const nothing: Record<ResetResult["outcome"], boolean> = {
    already_used: false,
    cooldown: true,
    no_answer: false,
    not_allowed: true,
    not_needed: true,
    not_offered: true,
    not_sent: true,
    rate_limited: true,
    reset: false,
    signed_out: true,
  };
  for (const outcome of [
    "already_used",
    "cooldown",
    "no_answer",
    "not_allowed",
    "not_needed",
    "not_offered",
    "not_sent",
    "rate_limited",
    "reset",
    "signed_out",
  ] as const) {
    const text = outcomeText({ outcome, provider: "claude" });
    assert.equal(text.startsWith("Nothing was used"), nothing[outcome], text);
  }
  assert.match(
    outcomeText({ outcome: "no_answer", provider: "codex" }),
    /may have been used/u
  );
  assert.match(
    outcomeText({
      outcome: "reset",
      provider: "codex",
      warning: "cooldown_not_cleared",
    }),
    /paused for a while/u
  );
});

test("unknown, refused and unanswered each say why", () => {
  assert.equal(
    unknownText({
      index: "a",
      provider: "claude",
      reason: "no_organization",
      state: "unknown",
    }),
    "Unknown: Claude did not say which organization the account belongs to."
  );
  assert.equal(
    refusedText({ reason: "account_changed" }),
    "Nothing was used: another account is behind this row now."
  );
  assert.match(
    unansweredText({ at: UNTIL, heldUntil: "2026-12-23T13:49:00Z" }),
    /until then none can be used/u
  );
  assert.match(
    unansweredText({ at: UNTIL }),
    /compare it before you use another/u
  );
});
