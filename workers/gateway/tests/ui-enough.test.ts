// The page's "Do we have enough accounts?" rows, from a made-up account list.
import assert from "node:assert/strict";
import { test } from "node:test";

import { SAMPLE_NOW } from "../ui/fixtures/sample.ts";
import {
  accountState,
  labHealth,
  modelCooldowns,
} from "../ui/src/account-state.ts";
import {
  enoughRows,
  resetText,
  uncountedText,
  weeklyText,
} from "../ui/src/enough.ts";
import { account, row, rows, when } from "./ui-enough-fixtures.ts";

await test("labs come in order, Claude and Codex first, named as labs", () => {
  assert.deepEqual(
    rows.map((each) => [each.lab, each.name]),
    [
      ["claude", "Anthropic"],
      ["codex", "OpenAI"],
      ["xai", "xAI"],
    ]
  );
});

await test("weekly left pools the serving accounts' windows, one account's worth each", () => {
  const claude = row("claude");
  assert.equal(claude.accounts, 3);
  assert.equal(claude.notServing, 1);
  assert.deepEqual(claude.plans, ["Max 20x"]);
  assert.ok(claude.weekly);
  assert.equal(claude.weekly.of, 2);
  assert.equal(claude.weekly.usedUp, 1);
  assert.ok(Math.abs(claude.weekly.left - 0.51) < 1e-9);
  assert.deepEqual(weeklyText(claude, claude.weekly), {
    amount: "0.51 of 2",
    label: "serving accounts' weekly left",
  });
  assert.equal(resetText(claude.weekly, when), "first reset Sun 09:00");
  assert.equal(uncountedText(claude), "1 of 3 isn't serving");
});

await test("Codex's week is the window of 10080 minutes, whatever its name", () => {
  const codex = row("codex");
  assert.ok(codex.weekly);
  assert.deepEqual(weeklyText(codex, codex.weekly), {
    amount: "0.18 of 1",
    label: "account's weekly left",
  });
  assert.equal(resetText(codex.weekly, when), "resets Tue 05:00");
  assert.equal(codex.fiveHour, null);
});

await test("the 5-hour column pools 5h windows, and is empty where no account reports one", () => {
  const claude = row("claude");
  assert.ok(claude.fiveHour);
  assert.equal(claude.fiveHour.of, 1);
  assert.ok(Math.abs(claude.fiveHour.share - 0.74) < 1e-9);
  assert.equal(row("xai").fiveHour, null);
});

await test("the health chips count what is wrong, one chip each, or say all is well", () => {
  assert.deepEqual(row("claude").health, {
    parts: [
      { text: "1 needs sign-in", tone: "warn" },
      { text: "1 cooling down", tone: "warn" },
    ],
    text: "1 needs sign-in · 1 cooling down",
    tone: "warn",
  });
  assert.deepEqual(row("codex").health.parts, [
    { text: "Healthy", tone: "ok" },
  ]);
  assert.deepEqual(row("xai").health, {
    parts: [{ text: "1 turned off", tone: "muted" }],
    text: "1 turned off",
    tone: "muted",
  });
  const two = [
    account("claude-work"),
    { ...account("claude-work"), index: "x" },
  ];
  assert.equal(labHealth(two, SAMPLE_NOW).text, "All healthy");
});

await test("a lab none of whose accounts serve says so in plain words", () => {
  assert.equal(
    uncountedText({ accounts: 1, notServing: 1, unread: 0 }),
    "It isn't serving"
  );
  assert.equal(
    uncountedText({ accounts: 3, notServing: 3, unread: 0 }),
    "None of 3 is serving"
  );
});

await test("a lab with no readings yet is unavailable, and a forecast can speak for it instead", () => {
  const fresh = {
    ...account("claude-work"),
    limits: { signals: {}, windows: [] },
  };
  const [only] = enoughRows([fresh], SAMPLE_NOW, when);
  assert.equal(only?.verdict.chip, "Unavailable");
  assert.equal(only?.weekly, null);
  const learning = {
    chip: "Learning",
    text: "Two weeks of readings needed.",
    title: null,
    tone: "muted",
  } as const;
  const [forecast] = enoughRows([fresh], SAMPLE_NOW, when, (lab) =>
    lab === "claude" ? learning : null
  );
  assert.equal(forecast?.verdict, learning);
});

await test("a reading whose window has reset since no longer counts", () => {
  const later = Date.parse("2026-03-16T09:00:00Z");
  const [claude] = enoughRows([account("claude-work")], later, when);
  assert.equal(claude?.weekly, null);
  assert.equal(claude?.unread, 1);
  assert.equal(
    uncountedText({ accounts: 1, notServing: 0, unread: 1 }),
    "1 has no weekly reading"
  );
});

await test("each account's state: available, cooling down until, needs sign-in, turned off", () => {
  assert.deepEqual(accountState(account("claude-work"), SAMPLE_NOW), {
    kind: "available",
  });
  assert.deepEqual(accountState(account("claude-spare"), SAMPLE_NOW), {
    kind: "cooling",
    until: "2026-03-14T14:00:00Z",
  });
  assert.deepEqual(accountState(account("claude-old"), SAMPLE_NOW), {
    kind: "sign-in",
  });
  assert.deepEqual(accountState(account("xai-key"), SAMPLE_NOW), {
    kind: "off",
  });
  assert.equal(modelCooldowns(account("codex-main"), SAMPLE_NOW).length, 1);
  assert.equal(
    modelCooldowns(account("codex-main"), Date.parse("2026-03-14T13:00:00Z"))
      .length,
    0
  );
  // A pause that has ended leaves the account unavailable only if the proxy still says so.
  assert.deepEqual(
    accountState(account("claude-spare"), Date.parse("2026-03-14T15:00:00Z")),
    {
      kind: "unavailable",
    }
  );
});
