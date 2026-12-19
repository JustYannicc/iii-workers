import assert from "node:assert/strict";

import { test } from "vitest";

import { FRESH_MS, limitsAnswer } from "../src/limits-read.ts";
import type { LimitsAnswer } from "../src/limits-read.ts";
import { codexKind, meaningOf } from "../src/limits-windows.ts";
import {
  credentialQuota,
  FABLE,
  modelCooldown,
  NOW,
  OPUS,
  reading,
  win,
} from "./limits-pool-builders.ts";
import { LIMITS_CASES } from "./limits-read-fixtures.ts";
import type { ShownWindow } from "./limits-read-fixtures.ts";

const SHOWN = [
  "id",
  "provider",
  "kind",
  "constraint",
  "windowDurationMins",
  "modelIds",
  "usedPercent",
  "effectiveUsedPercent",
  "weighting",
  "resetsAt",
  "effectiveResetsAt",
] as const;

const shown = (window: LimitsAnswer["display"]["windows"][number]) =>
  Object.fromEntries(
    SHOWN.flatMap((key) =>
      window[key] === undefined ? [] : [[key, window[key]] as const]
    )
  );

const answerOf = (...args: Parameters<typeof limitsAnswer>) => {
  const outcome = limitsAnswer(...args);
  assert.ok("answer" in outcome, "a fresh reading is answered");
  return outcome.answer;
};

for (const { expected, keyModels, name, reading: pool } of LIMITS_CASES) {
  test(name, () => {
    const answer = answerOf(pool, keyModels, NOW);
    assert.equal(answer.version, 1);
    if (expected.complete !== undefined) {
      assert.equal(answer.complete, expected.complete);
    }
    if (expected.pool !== undefined) {
      assert.deepEqual(answer.pool, expected.pool);
    }
    if (expected.recovery !== undefined) {
      assert.deepEqual(answer.recovery, expected.recovery);
    }
    if (expected.display !== undefined) {
      assert.deepEqual(
        answer.display.windows.map(shown),
        expected.display.map((window: ShownWindow) => ({ ...window }))
      );
    }
    // Each model the key sees appears exactly once.
    assert.deepEqual(
      answer.recovery.flatMap((entry) => entry.modelIds).toSorted(),
      [...new Set(keyModels)].toSorted()
    );
  });
}

test("F6 a reading older than 90 seconds is not answered; one at the bound is", () => {
  const pool = reading(
    { A: { models: [OPUS] } },
    Date.parse("2026-12-20T11:55:00.000Z")
  );
  assert.deepEqual(limitsAnswer(pool, [OPUS], NOW), { retryAfterSeconds: 30 });
  assert.deepEqual(limitsAnswer(undefined, [OPUS], NOW), {
    retryAfterSeconds: 30,
  });
  const atBound = answerOf(pool, [OPUS], pool.observedAt + FRESH_MS);
  assert.equal(atBound.observedAt, "2026-12-20T11:55:00.000Z");
  assert.equal(atBound.freshUntil, "2026-12-20T11:56:30.000Z");
  assert.deepEqual(limitsAnswer(pool, [OPUS], pool.observedAt + FRESH_MS + 1), {
    retryAfterSeconds: 30,
  });
});

test("the answer names no account: no index, label, subscription or plan", () => {
  const live = LIMITS_CASES.find((each) => each.name.startsWith("F4 "));
  assert.ok(live !== undefined);
  const shared = LIMITS_CASES.find((each) => each.name.startsWith("F10"));
  assert.ok(shared !== undefined);
  for (const { keyModels, reading: pool } of [live, shared]) {
    const text = JSON.stringify(answerOf(pool, keyModels, NOW));
    for (const account of pool.accounts) {
      assert.equal(text.includes(account.index), false, account.index);
      assert.equal(text.includes(account.label), false, account.label);
    }
    assert.equal(text.includes("@example.com"), false);
  }
  const planned = LIMITS_CASES.find((each) => each.name.startsWith("F9 "));
  assert.ok(planned !== undefined);
  const text = JSON.stringify(answerOf(planned.reading, [OPUS], NOW));
  assert.equal(text.includes("Max"), false);
  assert.equal(text.includes("Pro"), false);
});

test("a block without a time, or a quota block beside another, is unknown; another cooldown alone is unavailable", () => {
  const untimed = reading({
    A: {
      down: true,
      models: [OPUS],
      cooldowns: [credentialQuota("2026-12-20T11:00:00.000Z")],
    },
  });
  const mixed = reading({
    A: {
      cooldowns: [credentialQuota("2026-12-20T13:00:00.000Z")],
      down: true,
      models: [OPUS],
    },
    B: { down: true, models: [OPUS] },
  });
  const otherReason = reading({
    A: {
      cooldowns: [
        modelCooldown(OPUS, "server_error", "2026-12-20T12:05:00.000Z"),
      ],
      models: [OPUS],
    },
  });
  const states = [untimed, mixed, otherReason].map(
    (pool) => answerOf(pool, [OPUS], NOW).recovery[0]?.state
  );
  assert.deepEqual(states, ["unknown", "unknown", "unavailable"]);
});

test("a model no account lists is unavailable, and a model cooldown for another model blocks nothing", () => {
  const pool = reading({
    A: {
      cooldowns: [modelCooldown(FABLE, "quota", "2026-12-20T13:00:00.000Z")],
      models: [OPUS],
    },
  });
  assert.deepEqual(answerOf(pool, [OPUS, "gpt-6-luna"], NOW).recovery, [
    { modelIds: [OPUS], resetsAt: null, state: "available" },
    { modelIds: ["gpt-6-luna"], resetsAt: null, state: "unavailable" },
  ]);
});

test("of two accounts behind one subscription, the newer figure counts", () => {
  const pool = reading({
    A: {
      email: "one@example.com",
      models: [OPUS],
      windows: [win("7d", 40, "2026-12-22T14:00:00.000Z")],
    },
    B: {
      email: "One@example.com",
      models: [OPUS],
      windows: [win("7d", 60, "2026-12-22T14:00:00.000Z")],
    },
  });
  const [older] = pool.accounts;
  assert.ok(older !== undefined);
  const accounts = pool.accounts.map((each) =>
    each === older
      ? {
          ...each,
          limits: { ...each.limits, observedAt: "2026-12-20T11:40:00.000Z" },
        }
      : each
  );
  const answer = answerOf({ ...pool, accounts }, [OPUS], NOW);
  assert.equal(answer.display.windows[0]?.usedPercent, 60);
  // The figure rests on the newer answer only.
  assert.equal(
    answer.display.windows[0]?.observedAt,
    "2026-12-20T11:50:00.000Z"
  );
});

test("a session's effective refill is omitted when a clock it needs is gone", () => {
  const pool = reading({
    A: {
      cooldowns: [credentialQuota("2026-12-20T15:00:00.000Z")],
      down: true,
      models: [OPUS],
      windows: [
        win("5h", 30, "2026-12-20T14:00:00.000Z"),
        win("7d", 100, undefined),
      ],
    },
  });
  const [session] = answerOf(pool, [OPUS], NOW).display.windows;
  assert.equal(session?.effectiveUsedPercent, 100);
  assert.equal(session?.resetsAt, "2026-12-20T14:00:00.000Z");
  assert.equal(session?.effectiveResetsAt, undefined);
});

test("Codex periods come from the duration, and without one only from what is known", () => {
  assert.equal(codexKind("primary", 300, undefined), "session");
  assert.equal(codexKind("primary", 10_080, undefined), "weekly");
  assert.equal(codexKind("secondary", 43_200, undefined), "monthly");
  assert.equal(codexKind("primary", undefined, "plus"), "session");
  assert.equal(codexKind("primary", undefined, "free"), "monthly");
  assert.equal(codexKind("primary", undefined, "go"), "monthly");
  assert.equal(codexKind("primary", undefined, undefined), "other");
  assert.equal(codexKind("secondary", undefined, undefined), "weekly");
});

test("window ids: Claude's named per-model week, and every other name under iii_", () => {
  const opus = meaningOf("claude", win("7d_opus", 10, undefined), undefined);
  assert.deepEqual(
    [opus.id, opus.kind, opus.constraint],
    ["seven_day_opus", "weekly", "quota"]
  );
  const oi = meaningOf("claude", win("7d_oi", 10, undefined), undefined);
  assert.deepEqual(
    [oi.id, oi.kind, oi.constraint],
    ["iii_7d_oi", "other", "unknown"]
  );
  const named = meaningOf(
    "codex",
    win("code_review", 10, undefined, { minutes: 300 }),
    undefined
  );
  assert.deepEqual(
    [named.id, named.kind, named.constraint],
    ["iii_code_review", "other", "unknown"]
  );
});
