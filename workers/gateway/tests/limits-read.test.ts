import assert from "node:assert/strict";

import { test } from "vitest";

import {
  FRESH_MS,
  limitsAnswer,
  staleRetrySeconds,
} from "../src/limits-read.ts";
import type { LimitsAnswer } from "../src/limits-read.ts";
import { codexKind, meaningOf } from "../src/limits-windows.ts";
import { readLimits } from "../src/limits.ts";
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
  // One refresh interval (30 s) and a margin.
  assert.equal(staleRetrySeconds(30_000), 35);
  const pool = reading(
    { A: { models: [OPUS] } },
    Date.parse("2026-12-20T11:55:00.000Z")
  );
  assert.deepEqual(limitsAnswer(pool, [OPUS], NOW), { retryAfterSeconds: 35 });
  assert.deepEqual(limitsAnswer(undefined, [OPUS], NOW), {
    retryAfterSeconds: 35,
  });
  const atBound = answerOf(pool, [OPUS], pool.observedAt + FRESH_MS);
  assert.equal(atBound.observedAt, "2026-12-20T11:55:00.000Z");
  assert.equal(atBound.freshUntil, "2026-12-20T11:56:30.000Z");
  assert.deepEqual(limitsAnswer(pool, [OPUS], pool.observedAt + FRESH_MS + 1), {
    retryAfterSeconds: 35,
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

/** Two accounts behind one subscription, A's figure first; `B` answered at `bAt`. */
const sharedPool = (
  first: number,
  second: number,
  bAt = "2026-12-20T11:50:00.000Z"
) => {
  const pool = reading({
    A: {
      email: "one@example.com",
      models: [OPUS],
      windows: [win("7d", first, "2026-12-22T14:00:00.000Z")],
    },
    B: {
      email: "One@example.com",
      models: [OPUS],
      windows: [win("7d", second, "2026-12-22T14:00:00.000Z")],
    },
  });
  const accounts = pool.accounts.map((each, at) =>
    at === 1 ? { ...each, limits: { ...each.limits, observedAt: bAt } } : each
  );
  return { ...pool, accounts };
};

const reversed = (pool: ReturnType<typeof sharedPool>) => ({
  ...pool,
  accounts: pool.accounts.toReversed(),
});

test("of two accounts behind one subscription answered at the same time, conflicting figures are withheld in either order", () => {
  const pool = sharedPool(40, 60);
  for (const each of [pool, reversed(pool)]) {
    const [window] = answerOf(each, [OPUS], NOW).display.windows;
    assert.equal(window?.usedPercent, null);
    assert.equal(window?.effectiveUsedPercent, null);
  }
});

test("of two accounts behind one subscription, a figure without its time cannot win either", () => {
  const pool = sharedPool(40, 60);
  const [, second] = pool.accounts;
  assert.ok(second !== undefined);
  const { observedAt: _, ...untimed } = second.limits;
  const accounts = [pool.accounts[0], { ...second, limits: untimed }].filter(
    (each) => each !== undefined
  );
  for (const each of [{ ...pool, accounts }, reversed({ ...pool, accounts })]) {
    const [window] = answerOf(each, [OPUS], NOW).display.windows;
    assert.equal(window?.usedPercent, null);
    assert.equal(window?.effectiveUsedPercent, null);
  }
});

test("of two accounts behind one subscription with the same figure, it counts once", () => {
  const pool = reading({
    ...Object.fromEntries(
      Object.entries({ A: "one@example.com", B: "one@example.com" }).map(
        ([handle, email]) => [
          handle,
          {
            email,
            models: [OPUS],
            windows: [win("7d", 40, "2026-12-22T14:00:00.000Z")],
          },
        ]
      )
    ),
    C: {
      email: "two@example.com",
      models: [OPUS],
      windows: [win("7d", 100, "2026-12-22T14:00:00.000Z")],
    },
  });
  const [window] = answerOf(pool, [OPUS], NOW).display.windows;
  // (40 + 100) / 2, not (40 + 40 + 100) / 3.
  assert.equal(window?.usedPercent, 70);
  assert.equal(window?.resetsAt, "2026-12-22T14:00:00.000Z");
});

test("of two accounts behind one subscription, the strictly newer figure counts, in either order", () => {
  const pool = sharedPool(40, 60, "2026-12-20T11:55:00.000Z");
  for (const each of [pool, reversed(pool)]) {
    const [window] = answerOf(each, [OPUS], NOW).display.windows;
    assert.equal(window?.usedPercent, 60);
    // The figure rests on the newer answer only.
    assert.equal(window?.observedAt, "2026-12-20T11:55:00.000Z");
  }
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

test("a spent session's effective refill is omitted when either clock it needs is past, whichever is later", () => {
  const past = "2026-12-20T11:00:00.000Z";
  const ahead = "2026-12-20T15:00:00.000Z";
  for (const [session, week] of [
    [past, ahead],
    [ahead, past],
  ]) {
    const pool = reading({
      A: {
        cooldowns: [credentialQuota(ahead)],
        down: true,
        models: [OPUS],
        windows: [win("5h", 100, session), win("7d", 100, week)],
      },
    });
    const five = answerOf(pool, [OPUS], NOW).display.windows.find(
      (window) => window.id === "five_hour"
    );
    assert.equal(five?.effectiveUsedPercent, 100, `${session} ${week}`);
    assert.equal(five?.effectiveResetsAt, undefined, `${session} ${week}`);
  }
});

test("a session's effective refill is omitted when any of its spent weeks has a past clock", () => {
  // The model's own session sits under two spent weeks: its own (ahead) and the account's (past).
  const pool = reading({
    A: {
      cooldowns: [credentialQuota("2026-12-20T15:00:00.000Z")],
      down: true,
      models: [OPUS],
      modelLimits: {
        [OPUS]: [
          win("5h", 30, "2026-12-20T14:00:00.000Z"),
          win("7d", 100, "2026-12-20T15:00:00.000Z"),
        ],
      },
      windows: [win("7d", 100, "2026-12-20T11:00:00.000Z")],
    },
  });
  const session = answerOf(pool, [OPUS], NOW).display.windows.find(
    (window) => window.id === "five_hour"
  );
  assert.deepEqual(session?.modelIds, [OPUS]);
  assert.equal(session?.effectiveUsedPercent, 100);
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

test("Claude's named per-model week keeps its id and unknown windows hide their names", () => {
  const opus = meaningOf("claude", win("7d_opus", 10, undefined), undefined);
  assert.deepEqual(
    [opus.id, opus.kind, opus.constraint],
    ["seven_day_opus", "weekly", "quota"]
  );
  const oi = meaningOf("claude", win("7d_oi", 10, undefined), undefined);
  assert.deepEqual(
    [oi.id, oi.label, oi.kind, oi.constraint],
    ["iii_other", "Other", "other", "unknown"]
  );
  const named = meaningOf(
    "codex",
    win("code_review", 10, undefined, { minutes: 300 }),
    undefined
  );
  assert.deepEqual(
    [named.id, named.label, named.kind, named.constraint],
    ["iii_other", "Other", "other", "unknown"]
  );
});

test("unknown ids follow private names across reads and input order, and move when the set changes", () => {
  const { windows } = readLimits(
    "codex",
    {
      "X-Codex-Additional-PrivateAccount-Primary-Used-Percent": "37",
      "X-Codex-Additional-PrivatePlan-Primary-Used-Percent": "11",
    },
    undefined
  );
  const read = (input: typeof windows, now: number) => {
    const pool = reading({
      A: { kind: "codex", models: ["gpt"], windows: input },
    });
    const answer = answerOf(pool, ["gpt"], now);
    assert.doesNotMatch(JSON.stringify(answer), /privateaccount|privateplan/iu);
    return answer.display.windows
      .toSorted((a, b) => a.id.localeCompare(b.id))
      .map(({ id, label, usedPercent }) => [id, label, usedPercent]);
  };
  const expected = [
    ["iii_other_1", "Other", 37],
    ["iii_other_2", "Other", 11],
  ];
  assert.deepEqual(read(windows, NOW), expected);
  assert.deepEqual(read(windows.toReversed(), NOW + 1000), expected);
  assert.deepEqual(read(windows.slice(1), NOW + 2000), [
    ["iii_other_1", "Other", 11],
  ]);
});

test("one private name in different model scopes gets distinct ids in either model order", () => {
  const pool = reading({
    A: {
      models: [OPUS, FABLE],
      modelLimits: {
        [OPUS]: [win("7d_private", 17, undefined)],
        [FABLE]: [win("7d_private", 23, undefined)],
      },
    },
  });
  for (const models of [
    [OPUS, FABLE],
    [FABLE, OPUS],
  ]) {
    const answer = answerOf(pool, models, NOW);
    assert.doesNotMatch(JSON.stringify(answer), /7d_private/u);
    assert.deepEqual(
      Object.fromEntries(
        answer.display.windows.map(({ id, usedPercent }) => [id, usedPercent])
      ),
      { iii_other_1: 23, iii_other_2: 17 }
    );
  }
});
