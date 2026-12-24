import assert from "node:assert/strict";

import { test } from "vitest";

import { SAMPLE_NOW } from "../ui/fixtures/sample.ts";
import {
  enoughRows,
  fiveHourCoverage,
  missingFiveHourText,
  missingWeeklyText,
} from "../ui/src/enough.ts";
import type { Account } from "../ui/src/types.ts";
import { account, row, rows, when } from "./ui-enough-fixtures.ts";

const LEARNING = "2 weeks of readings needed";

test("without a forecast nothing is Covered: read figures say Learning, with no title", () => {
  assert.deepEqual(row("claude").verdict, {
    chip: "Learning",
    text: LEARNING,
    title: null,
    tone: "muted",
  });
  assert.deepEqual(row("codex").verdict, {
    chip: "Learning",
    text: LEARNING,
    title: null,
    tone: "muted",
  });
  for (const each of rows) {
    assert.notEqual(each.verdict.chip, "Covered");
  }
});

test("a lab turned off on purpose is neutral, not a Tight warning", () => {
  assert.deepEqual(row("xai").verdict, {
    chip: "Turned off",
    text: "Its account is turned off.",
    title: null,
    tone: "muted",
  });
});

test("a lab whose every read window is used up is tight until the first reset", () => {
  const { nextRetryAt: _gone, ...spent } = {
    ...account("claude-spare"),
    available: true,
    cooldowns: [],
  };
  const [only] = enoughRows([spent], SAMPLE_NOW, when);
  assert.ok(only);
  assert.equal(only.verdict.chip, "Tight");
  assert.equal(only.verdict.title, "Weekly limit used up.");
  assert.equal(only.verdict.text, "Back Sun 09:00.");
});

test("unread accounts beside used-up ones leave the answer unavailable", () => {
  const { nextRetryAt: _gone, ...spent } = {
    ...account("claude-spare"),
    available: true,
    cooldowns: [],
  };
  const unread = {
    ...account("claude-work"),
    index: "u",
    limits: { signals: {}, windows: [] },
  };
  const [only] = enoughRows([spent, unread], SAMPLE_NOW, when);
  assert.equal(only?.verdict.chip, "Unavailable");
  assert.equal(
    only?.verdict.text,
    "1 account has no weekly reading yet; each reports one with its next answer."
  );
});

test("a lab whose limits the gateway never reads says so, not that a reading is coming", () => {
  const on = {
    ...account("xai-key"),
    available: true,
    enabled: true,
    status: "active",
  };
  const [xai] = enoughRows([on], SAMPLE_NOW, when);
  assert.ok(xai);
  assert.equal(xai.limitsRead, false);
  assert.equal(xai.verdict.chip, "Unavailable");
  assert.equal(
    xai.verdict.text,
    "xAI's limits aren't read here, so how much is left isn't known."
  );
  assert.equal(missingWeeklyText(xai), "xAI's limits aren't read here");
  assert.equal(missingFiveHourText(xai), "—");
});

test("the 5-hour cell says how many accounts it covers, and tells no reading from no window", () => {
  const claude = row("claude");
  assert.ok(claude.fiveHour);
  assert.equal(fiveHourCoverage(claude, claude.fiveHour), " · 1 of 2 accounts");
  assert.equal(missingFiveHourText(row("codex")), "no 5-hour window");
  const later = Date.parse("2026-03-14T16:00:00Z");
  const [stale] = enoughRows([account("claude-work")], later, when);
  assert.ok(stale);
  assert.equal(stale.fiveHour, null);
  assert.equal(missingFiveHourText(stale), "No 5-hour reading");
});

test("pooled figures carry each account's reading time and whether it is cooling down", () => {
  const claude = row("claude");
  assert.deepEqual(claude.weekly?.readings, [
    { at: Date.parse("2026-03-14T11:58:00Z"), cooling: false },
    { at: Date.parse("2026-03-14T10:00:00Z"), cooling: true },
  ]);
  assert.deepEqual(row("codex").weekly?.readings, [
    { at: Date.parse("2026-03-14T11:50:00Z"), cooling: false },
  ]);
});

test("a lab none of whose accounts can serve is waiting, not tight", () => {
  const signedOut = account("claude-old");
  const [only] = enoughRows([signedOut], SAMPLE_NOW, when);
  assert.deepEqual(only?.verdict, {
    chip: "Unavailable",
    text: "Waiting for every account to serve again. It isn't turned on and signed in.",
    title: null,
    tone: "muted",
  });
  const [cooling] = enoughRows([account("claude-spare")], SAMPLE_NOW, when);
  assert.equal(
    cooling?.verdict.text,
    "Waiting for every account to serve again. The first one is back Sat 14:00."
  );
});

const weeklyAt = (
  label: string,
  index: string,
  leftPercent: number
): Account => {
  const base = account(label);
  return {
    ...base,
    index,
    limits: {
      ...base.limits,
      windows: [
        {
          leftPercent,
          name: "7d",
          resetsAt: "2026-03-16T08:00:00Z",
          usedPercent: 100 - leftPercent,
        },
      ],
    },
  };
};

test("a lab under a tenth of its weekly limit is running low, short of a forecast", () => {
  const [low] = enoughRows(
    [weeklyAt("claude-work", "a", 4), weeklyAt("claude-work", "b", 2)],
    SAMPLE_NOW,
    when
  );
  assert.deepEqual(low?.verdict, {
    chip: "Running low",
    reason: "At or below the weekly reserve",
    text: "3% of the weekly limit left.",
    title: null,
    tone: "warn",
  });
  // Reaching the reserve is a warning too.
  const [enough] = enoughRows(
    [weeklyAt("claude-work", "a", 10), weeklyAt("claude-work", "b", 10)],
    SAMPLE_NOW,
    when
  );
  assert.equal(enough?.verdict.chip, "Running low");
});

const cooling = (index: string, retryAt: string): Account => ({
  ...account("claude-spare"),
  index,
  nextRetryAt: retryAt,
  cooldowns: [
    {
      reason: "credential_quota",
      remainingSeconds: 60,
      retryAt,
      scope: "credential",
    },
  ],
});

test("a lab with more than half its accounts unable to serve is running low, and says when the first is back", () => {
  const [low] = enoughRows(
    [
      weeklyAt("claude-work", "a", 60),
      cooling("b", "2026-03-14T15:00:00Z"),
      cooling("c", "2026-03-14T14:00:00Z"),
    ],
    SAMPLE_NOW,
    when
  );
  assert.equal(low?.verdict.chip, "Running low");
  assert.equal(
    low?.verdict.text,
    "20% of the weekly limit left; 2 of 3 accounts cooling down. First back Sat 14:00."
  );
  // Exactly half is not more than half.
  const [half] = enoughRows(
    [weeklyAt("claude-work", "a", 60), cooling("b", "2026-03-14T15:00:00Z")],
    SAMPLE_NOW,
    when
  );
  assert.equal(half?.verdict.chip, "Learning");
});
