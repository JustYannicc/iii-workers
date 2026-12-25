import assert from "node:assert/strict";

import { test } from "vitest";

import { apiKey, claudeActive, codexIdle, FIXTURE_NOW } from "./fixtures.ts";
import { assertNothingPrivate } from "./harness.ts";
import {
  CLAUDE,
  CODEX,
  CODEX_USAGE_URL,
  CREDITS_URL,
  credit,
  grant,
  LATER,
  ORG,
  PROFILE_URL,
  said,
  USAGE_URL,
  world,
} from "./resets-fixtures.ts";

const UNTIL = "2026-03-20T13:46:00.000Z";
const SOONER = "2026-03-16T08:00:00Z";

test("each account's resets are read once, through the proxy, with the account's own sign-in", async () => {
  const { calls, events, list, spends } = world();
  const answer = await list();
  assert.deepEqual(
    answer.accounts.map((entry) => [entry.index, entry.provider, entry.state]),
    [
      [CLAUDE, "claude", "read"],
      [CODEX, "codex", "read"],
    ]
  );
  assert.deepEqual(
    calls.map(({ url }) => url).toSorted(),
    [PROFILE_URL, USAGE_URL, CREDITS_URL].toSorted()
  );
  for (const { header } of calls) {
    assert.equal(header.Authorization, "Bearer $TOKEN$");
  }
  assert.equal(
    calls.find(({ url }) => url === USAGE_URL)?.header["anthropic-beta"],
    "oauth-2025-04-20"
  );
  assert.deepEqual(spends(), []);
  const told = JSON.stringify([answer, events]);
  assertNothingPrivate(told);
  for (const id of [ORG, "grant_week", "credit_one"]) {
    assert.equal(told.includes(id), false, id);
  }
});

test.each([
  [{ clears: ["five_hour"] }, "five_hour"],
  [{ clears: ["seven_day"] }, "week"],
  [{ clears: ["five_hour", "seven_day"] }, "both"],
  [{ clears: undefined, type: "session" }, "five_hour"],
  [{ clears: undefined, type: "weekly" }, "week"],
  [{ clears: undefined, type: "full" }, "both"],
  [
    { clears: ["seven_day_overage_included"], gives_back_weekly: true },
    "fable",
  ],
  // Nothing said, something unheard of, or two fields that disagree: never a guess.
  [{ clears: undefined }, "not_stated"],
  [{ clears: [] }, "not_stated"],
  [{ clears: ["something_new"] }, "not_stated"],
  [{ clears: ["five_hour"], type: "weekly" }, "not_stated"],
] as const)("a Claude reset with %j refills %s", async (fields, refills) => {
  const found = await world({ grants: [grant(fields)] }).account(CLAUDE);
  assert.ok(found.state === "read");
  assert.partialDeepStrictEqual(found.resets, [
    { batches: [{ left: 2, until: UNTIL }], left: 2, refills },
  ]);
});

test("resets of one kind are one line, and the one that ends first is the one offered", async () => {
  const both = world({
    grants: [
      grant({ id: "late" }),
      grant({ ends_at: SOONER, id: "soon", resets_left: 1 }),
      grant({ clears: ["five_hour"], id: "short", resets_left: 1 }),
    ],
  });
  const found = await both.account(CLAUDE);
  assert.ok(found.state === "read");
  assert.deepEqual(
    found.resets.map(({ left, refills }) => [refills, left]),
    [
      ["week", 3],
      ["five_hour", 1],
    ]
  );
  assert.deepEqual(found.resets[0]?.batches, [
    { left: 1, until: "2026-03-16T08:00:00.000Z" },
    { left: 2, until: UNTIL },
  ]);
  await both.use(await both.press(CLAUDE));
  assert.match(both.spends()[0]?.data ?? "", /"grant_id":"soon"/u);
});

test("a Codex reset says what OpenAI says of it, and never claims a window it did not name", async () => {
  const { account } = world({
    credits: [
      credit({ description: "Reset your current usage limits" }),
      credit({ expires_at: null, id: "two" }),
      credit({ id: "gone", status: "redeemed" }),
    ],
  });
  const found = await account(CODEX);
  assert.ok(found.state === "read");
  assert.partialDeepStrictEqual(found.resets, [
    {
      batches: [{ left: 1, until: UNTIL }],
      left: 1,
      refills: "not_stated",
      says: "Reset your current usage limits",
    },
    { batches: [{ left: 1 }], left: 1, refills: "not_stated" },
  ]);
  assert.equal(found.resets[1]?.says, undefined);
});

test("no resets is an answer: used-up, ended and ineligible ones are none", async () => {
  const ended = new Date(FIXTURE_NOW - 1000).toISOString();
  const { list } = world({
    credits: [credit({ expires_at: ended })],
    grants: [grant({ resets_left: 0 }), grant({ ends_at: ended, id: "old" })],
  });
  const { accounts } = await list();
  for (const entry of accounts) {
    assert.ok(entry.state === "read");
    assert.deepEqual(entry.resets, []);
  }
  const ineligible = await world({
    answers: { [USAGE_URL]: said({ cedar_ember: { eligible: false } }) },
  }).account(CLAUDE);
  assert.ok(ineligible.state === "read");
  assert.deepEqual(ineligible.resets, []);
});

test.each([
  [{ paused: true }, "paused", undefined],
  [{ starts_at: LATER }, "not_started", UNTIL],
  [{ cooldown_until: LATER, usable_now: false }, "cooldown", UNTIL],
  [{ usable_now: false, use_requires_limit: true }, "needs_limit", undefined],
  [{ usable_now: false }, "not_now", undefined],
  [{ usable_now: undefined }, "not_now", undefined],
] as const)(
  "a reset with %j is shown as %s and offers no button",
  async (fields, blocked, from) => {
    const found = await world({ grants: [grant(fields)] }).account(CLAUDE);
    assert.ok(found.state === "read");
    const [reset] = found.resets;
    assert.equal(reset?.blocked, blocked);
    assert.equal(reset?.from, from);
    assert.equal(reset?.offer, undefined);
  }
);

test("one grant that cannot be read is counted beside the ones that can, and alone it is unknown", async () => {
  const some = await world({
    grants: [grant(), { id: "Not An Id!", resets_left: 1 }],
  }).account(CLAUDE);
  assert.ok(some.state === "read");
  assert.equal(some.unreadable, 1);
  assert.equal(some.resets.length, 1);
  const none = await world({ grants: [{ id: 4 }] }).account(CLAUDE);
  assert.partialDeepStrictEqual(none, {
    reason: "unreadable",
    state: "unknown",
  });
});

test.each([
  [CLAUDE, PROFILE_URL, said({ account: { uuid: "a" } }), "no_organization"],
  [CLAUDE, PROFILE_URL, said({}, 403), "not_allowed"],
  [CLAUDE, USAGE_URL, said({ five_hour: null }), "not_in_answer"],
  [CLAUDE, USAGE_URL, said({}, 401), "signed_out"],
  [CLAUDE, USAGE_URL, said({}, 429), "rate_limited"],
  [CLAUDE, USAGE_URL, said({}, 500), "provider_error"],
  [CLAUDE, USAGE_URL, said("not an object"), "unreadable"],
  [CODEX, CREDITS_URL, "unreachable", "no_answer"],
  [
    CODEX,
    CREDITS_URL,
    { body: { error: "auth token not found" }, status: 400 },
    "signed_out",
  ],
  [CODEX, CREDITS_URL, said({ credits: "none" }), "unreadable"],
] as const)(
  "unknown always comes with its reason: %s at %s",
  async (index, url, answer, reason) => {
    const { account, spends } = world({ answers: { [url]: answer } });
    assert.partialDeepStrictEqual(await account(index), {
      reason,
      state: "unknown",
    });
    assert.deepEqual(spends(), []);
  }
);

test("a turned-off account and one without an account id are unknown and nothing is asked of the vendor", async () => {
  const { calls, list } = world({
    files: [
      { ...claudeActive, disabled: true },
      { ...codexIdle, id_token: { plan_type: "plus" } },
      { ...codexIdle, auth_index: "no-address", email: null },
      apiKey,
      { ...claudeActive, account_type: "api_key", auth_index: "key" },
    ],
  });
  const { accounts } = await list();
  assert.deepEqual(
    accounts.map((entry) => [
      entry.index,
      entry.state === "unknown" ? entry.reason : entry.state,
    ]),
    [
      [CLAUDE, "turned_off"],
      [CODEX, "no_account_id"],
      ["no-address", "no_account_id"],
    ]
  );
  assert.deepEqual(calls, []);
});

test("one account read for the question brings its limits, and no other account is asked", async () => {
  const claude = world();
  const [found, ...others] = await claude.check(CLAUDE);
  assert.deepEqual(others, []);
  assert.ok(found?.state === "read");
  assert.deepEqual(
    found.limits?.windows.map(({ name, usedPercent }) => [name, usedPercent]),
    [
      ["5h", 0],
      ["7d", 12.5],
      ["7d_Fable", 40],
    ]
  );
  assert.deepEqual(found.holder, {
    email: "active@example.com",
    label: "claude-bbbbbb",
    organization: "Example",
  });
  assertNothingPrivate(JSON.stringify(claude.events));
  assert.equal(found.limits?.observedAt, new Date(FIXTURE_NOW).toISOString());
  // Claude says both in one answer, so it is asked once.
  assert.deepEqual(
    claude.calls.map(({ url }) => url),
    [PROFILE_URL, USAGE_URL]
  );
  const codex = world();
  const [credits] = await codex.check(CODEX);
  assert.ok(credits?.state === "read");
  assert.deepEqual(credits.holder, {
    email: "codex@example.com",
    label: "codex-cccccc",
    plan: "plus",
  });
  assert.equal(credits.limits?.windows.length, 2);
  assert.deepEqual(
    codex.calls.map(({ url }) => url),
    [CREDITS_URL, CODEX_USAGE_URL]
  );
});

test("a window the plan does not have is no limit of the account", async () => {
  const codex = world({
    answers: {
      [CODEX_USAGE_URL]: said({
        rate_limit: {
          primary_window: { limit_window_seconds: 604_800, used_percent: 3 },
          secondary_window: { limit_window_seconds: 0, used_percent: 0 },
        },
      }),
    },
  });
  const [found] = await codex.check(CODEX);
  assert.ok(found?.state === "read");
  assert.deepEqual(
    found.limits?.windows.map(({ name }) => name),
    ["primary"]
  );
});

test("limits that cannot be read leave the resets readable and the limits out", async () => {
  const codex = world({ answers: { [CODEX_USAGE_URL]: said({}, 500) } });
  const [found] = await codex.check(CODEX);
  assert.ok(found?.state === "read");
  assert.equal(found.resets.length, 1);
  assert.equal(found.limits, undefined);
  const claude = world({
    answers: {
      [USAGE_URL]: said({
        cedar_ember: { eligible: true, grants: [grant()] },
        five_hour: { utilization: "a lot" },
      }),
    },
  });
  const [odd] = await claude.check(CLAUDE);
  assert.ok(odd?.state === "read");
  assert.equal(odd.resets.length, 1);
  assert.equal(odd.limits, undefined);
});
