// The page's "Do we have enough accounts?" rows, from a made-up account list.
import assert from "node:assert/strict";
import { test } from "node:test";

import { SAMPLE_NOW, sampleList } from "../ui/fixtures/sample.ts";
import {
  accountState,
  labHealth,
  modelCooldowns,
} from "../ui/src/account-state.ts";
import {
  enoughRows,
  fiveHourCoverage,
  missingFiveHourText,
  missingWeeklyText,
  resetText,
  uncountedText,
  weeklyText,
} from "../ui/src/enough.ts";
import { whenText } from "../ui/src/format.ts";
import type { Account } from "../ui/src/types.ts";

const when = (at: string) => whenText(at, "UTC");
const rows = enoughRows(sampleList.accounts, SAMPLE_NOW, when);
const row = (lab: string) => {
  const found = rows.find((each) => each.lab === lab);
  assert.ok(found, `no row for ${lab}`);
  return found;
};
const account = (label: string): Account => {
  const found = sampleList.accounts.find((each) => each.label === label);
  assert.ok(found, `no account ${label}`);
  return found;
};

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

const LEARNING = "2 weeks of readings needed";

await test("without a forecast nothing is Covered: read figures say Learning, with no title", () => {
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

await test("a lab turned off on purpose is neutral, not a Tight warning", () => {
  assert.deepEqual(row("xai").verdict, {
    chip: "Turned off",
    text: "Its account is turned off.",
    title: null,
    tone: "muted",
  });
});

await test("a lab whose every read window is used up is tight until the first reset", () => {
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

await test("unread accounts beside used-up ones leave the answer unavailable", () => {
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

await test("a lab whose limits the gateway never reads says so, not that a reading is coming", () => {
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

await test("the 5-hour cell says how many accounts it covers, and tells no reading from no window", () => {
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

await test("pooled figures carry their oldest reading's time", () => {
  const claude = row("claude");
  assert.equal(claude.weekly?.readAt, Date.parse("2026-03-14T10:00:00Z"));
  assert.equal(row("codex").weekly?.readAt, Date.parse("2026-03-14T11:50:00Z"));
});

await test("a lab none of whose accounts can serve is waiting, not tight", () => {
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
