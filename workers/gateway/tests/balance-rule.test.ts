// The balancing rule, as data: no proxy, no engine.
import assert from "node:assert/strict";

import { test } from "vitest";

import type { RuleAccountFacts } from "../src/balance-contract.ts";
import { planSize, ruleWindow, shares } from "../src/balance-rule.ts";
import { balanceDefaults } from "../src/balance-settings.ts";
import type { RuleParameters } from "../src/balance-settings.ts";

const NOW = Date.parse("2026-03-14T12:00:00Z");
const HOUR = 3_600_000;
const at = (ms: number) => new Date(NOW + ms).toISOString();

const account = (
  index: string,
  left: number,
  resetIn: number,
  extra: Partial<RuleAccountFacts> = {}
): RuleAccountFacts => ({
  available: true,
  cooldowns: [],
  enabled: true,
  index,
  kind: "claude",
  label: `claude-${index}`,
  limits: {
    observedAt: at(-60_000),
    windows: [
      {
        leftPercent: left,
        name: "7d",
        resetsAt: at(resetIn),
        usedPercent: 100 - left,
      },
    ],
  },
  ...extra,
});

const rule = (
  accounts: readonly RuleAccountFacts[],
  settings: Partial<RuleParameters> = {}
) => {
  const [vendor] = shares(accounts, NOW, { ...balanceDefaults, ...settings });
  assert.ok(vendor);
  return vendor;
};

const weights = (
  accounts: readonly RuleAccountFacts[],
  settings: Partial<RuleParameters> = {}
) => rule(accounts, settings).accounts.map((each) => each.weight);

test("the worked example: 20% left in an hour against 80% left in a day, then in six days", () => {
  const a = account("a", 20, HOUR);
  assert.deepEqual(weights([a, account("b", 80, 24 * HOUR)]), [86, 14]);
  assert.deepEqual(weights([a, account("b", 80, 6 * 24 * HOUR)]), [97, 3]);
  const [first] = rule([a, account("b", 80, 24 * HOUR)]).accounts;
  assert.equal(first?.reason, "reading");
  assert.equal(
    first?.why,
    "20% left, resets in 1h: most of the new conversations"
  );
});

test("every usable account keeps a weight of at least 1, because 0 means never to the proxy", () => {
  const result = rule([account("a", 20, HOUR), account("b", 1, 6 * 24 * HOUR)]);
  assert.equal(result.accounts[1]?.weight, 1);
  assert.equal(result.accounts[1]?.usable, true);
});

test("an invalid reading shares the vendor evenly, or gives that account the average", () => {
  const unread = account("c", 50, HOUR, { limits: { windows: [] } });
  const passed = account("d", 50, -HOUR);
  for (const odd of [unread, passed]) {
    const even = rule([
      account("a", 20, HOUR),
      account("b", 80, 24 * HOUR),
      odd,
    ]);
    assert.equal(even.even, true);
    assert.deepEqual(
      even.accounts.map((each) => each.weight),
      [33, 33, 33]
    );
    assert.deepEqual(
      even.accounts.map((each) => each.reason),
      ["even", "even", "no-reading"]
    );
    assert.equal(even.accounts[2]?.why, "no reading yet: an even share");
  }
  const average = rule(
    [account("a", 20, HOUR), account("b", 20, HOUR), unread],
    {
      unknown: "average",
    }
  );
  assert.equal(average.even, false);
  assert.deepEqual(
    average.accounts.map((each) => each.weight),
    [33, 33, 33]
  );
});

test("used up, refused, cooling down, off and unavailable accounts get no share, and say until when", () => {
  const spent = account("spent", 0, 9 * HOUR);
  const refused = account("refused", 40, 24 * HOUR, {
    limits: {
      observedAt: at(-60_000),
      windows: [
        { leftPercent: 40, name: "7d", resetsAt: at(24 * HOUR) },
        {
          leftPercent: 0,
          name: "5h",
          resetsAt: at(2 * HOUR),
          status: "rejected",
        },
      ],
    },
  });
  const cooling = account("cool", 90, 24 * HOUR, {
    available: false,
    cooldowns: [{ retryAt: at(3 * HOUR), scope: "credential" }],
  });
  const off = account("off", 90, 24 * HOUR, { enabled: false });
  const gone = account("gone", 90, 24 * HOUR, { available: false });
  const result = rule([
    account("a", 50, HOUR),
    spent,
    refused,
    cooling,
    off,
    gone,
  ]);
  assert.deepEqual(
    result.accounts.map((each) => [each.reason, each.weight, each.until]),
    [
      ["reading", 100, undefined],
      ["used-up", 1, at(9 * HOUR)],
      ["refused", 1, at(2 * HOUR)],
      ["cooling", 1, at(3 * HOUR)],
      ["off", 1, undefined],
      ["unavailable", 1, undefined],
    ]
  );
  assert.equal(result.accounts[1]?.why, "used up for 9h: none");
  assert.equal(result.accounts[4]?.why, "turned off: none");
  // Once its reset has passed, the spent account's reading is invalid: an even share until it answers.
  const after = shares(
    [account("a", 50, HOUR), spent],
    NOW + 10 * HOUR,
    balanceDefaults
  );
  assert.equal(after[0]?.accounts[1]?.reason, "no-reading");
});

test("a reserve keeps the last of an account back", () => {
  const result = rule([account("a", 4, HOUR), account("b", 60, 24 * HOUR)], {
    reservePercent: 5,
  });
  assert.deepEqual(
    result.accounts.map((each) => [each.reason, each.weight]),
    [
      ["reserve", 0],
      ["reading", 100],
    ]
  );
});

test("pins fix a share or skip an account, whatever its reading says", () => {
  const result = rule(
    [
      account("a", 20, HOUR),
      account("b", 80, 24 * HOUR),
      account("c", 0, HOUR),
    ],
    {
      pins: { b: "skip", c: 30 },
    }
  );
  assert.deepEqual(
    result.accounts.map((each) => [each.reason, each.weight]),
    [
      ["reading", 70],
      ["skipped", 0],
      ["pinned", 30],
    ]
  );
});

test("when only pinned accounts can serve, their shares cover all traffic", () => {
  const accounts = [account("a", 20, HOUR), account("b", 80, HOUR)];
  assert.deepEqual(weights(accounts, { pins: { a: 10, b: 30 } }), [25, 75]);
  const { accounts: pinned } = rule(accounts, { pins: { a: 10, b: 30 } });
  assert.ok(
    Math.abs(pinned.reduce((sum, { share }) => sum + share, 0) - 1) <= 1e-6
  );
  assert.deepEqual(
    rule(accounts, { pins: { a: 0, b: 0 } }).accounts.map(
      ({ share, usable }) => [share, usable]
    ),
    [
      [0, false],
      [0, false],
    ]
  );
});

test("plan size, when on, weighs what is left by the plan's multiple", () => {
  assert.equal(planSize("default_claude_max_20x"), 20);
  assert.equal(planSize("pro"), 1);
  const big = account("big", 50, HOUR, { plan: "default_claude_max_20x" });
  const small = account("small", 50, HOUR, { plan: "pro" });
  assert.deepEqual(weights([big, small]), [50, 50]);
  assert.deepEqual(weights([big, small], { planSize: true }), [95, 5]);
});

test("the window is the longest by its minutes, and a model's window never counts", () => {
  const codex: RuleAccountFacts = {
    ...account("x", 0, HOUR),
    kind: "codex",
    limits: {
      observedAt: at(0),
      windows: [
        { name: "7d_oi", resetsAt: at(HOUR), usedPercent: 3 },
        {
          name: "primary",
          resetsAt: at(HOUR),
          usedPercent: 22,
          windowMinutes: 10_080,
        },
        {
          name: "secondary",
          resetsAt: at(HOUR),
          usedPercent: 90,
          windowMinutes: 300,
        },
      ],
    },
  };
  assert.equal(ruleWindow(codex, "long")?.name, "primary");
  assert.equal(ruleWindow(codex, "short")?.name, "secondary");
});

const week = (name: string, usedPercent: number) => ({
  leftPercent: 100 - usedPercent,
  name,
  resetsAt: at(48 * HOUR),
  usedPercent,
  windowMinutes: 10_080,
});

const codex = (...windows: RuleAccountFacts["limits"]["windows"]) =>
  account("a", 0, 0, {
    kind: "codex",
    limits: { observedAt: at(-60_000), windows },
  });

test("a Codex account goes by its own week, not by the week of one model, in either order", () => {
  const own = week("secondary", 90);
  const models = week("bengalfox-secondary", 5);
  for (const windows of [
    [own, models],
    [models, own],
  ]) {
    assert.equal(ruleWindow(codex(...windows), "long")?.name, "secondary");
    assert.equal(rule([codex(...windows)]).accounts[0]?.left, 0.1);
  }
  // Without its own, what the account has left is not known.
  assert.equal(ruleWindow(codex(models), "long"), undefined);
  assert.equal(rule([codex(models)]).accounts[0]?.reason, "no-reading");
});
