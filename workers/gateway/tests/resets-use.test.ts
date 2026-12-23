import assert from "node:assert/strict";

import { Effect, Schema } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import { ResetRefused, resetUse } from "../src/contracts.ts";
import { claudeActive, codexIdle, FIXTURE_NOW } from "./fixtures.ts";
import { assertNothingPrivate } from "./harness.ts";
import {
  CLAIM_URL,
  CLAUDE,
  CODEX,
  CODEX_USAGE_URL,
  CONSUME_URL,
  credit,
  grant,
  ORG,
  said,
  USAGE_URL,
  world,
} from "./resets-fixtures.ts";

const MINUTE = 60_000;
const RESETS = "2026-03-20T13:46:00.000Z";
const Sent = Schema.fromJsonString(
  Schema.Struct({
    credit_id: Schema.optionalKey(Schema.String),
    grant_id: Schema.optionalKey(Schema.String),
    program: Schema.optionalKey(Schema.String),
    redeem_request_id: Schema.optionalKey(Schema.String),
    request_id: Schema.optionalKey(Schema.String),
  })
);
const decodeSent = Schema.decodeUnknownSync(Sent);
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

const refusal = (
  result: Awaited<ReturnType<ReturnType<typeof world>["use"]>>
) => {
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ResetRefused,
    JSON.stringify(result)
  );
  return result.failure.reason;
};

const outcome = (
  result: Awaited<ReturnType<ReturnType<typeof world>["use"]>>
) => {
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return result.success;
};

test("a press uses one Claude reset, clears the proxy's pause and answers with fresh limits", async () => {
  const { cleared, events, eventsOf, press, spends, use } = world();
  const answer = outcome(await use(await press(CLAUDE)));
  assert.deepEqual(answer, {
    limits: {
      observedAt: new Date(FIXTURE_NOW).toISOString(),
      signals: {},
      windows: [
        { leftPercent: 100, name: "5h", resetsAt: RESETS, usedPercent: 0 },
        { leftPercent: 87.5, name: "7d", resetsAt: RESETS, usedPercent: 12.5 },
        {
          leftPercent: 60,
          name: "7d_Fable",
          resetsAt: RESETS,
          usedPercent: 40,
        },
      ],
    },
    outcome: "reset",
    provider: "claude",
  });
  const [spend, ...more] = spends();
  assert.deepEqual(more, []);
  assert.equal(spend?.url, CLAIM_URL);
  assert.equal(spend.auth_index, CLAUDE);
  const sent = decodeSent(spend.data);
  assert.partialDeepStrictEqual(sent, {
    grant_id: "grant_week",
    program: "cedar_ember",
  });
  assert.match(sent.request_id ?? "", UUID);
  assert.deepEqual(cleared, [{ auth_index: CLAUDE }]);
  await eventsOf("gateway::resets::use");
  const told = JSON.stringify(events);
  assertNothingPrivate(told);
  for (const id of [
    ORG,
    "grant_week",
    sent.request_id ?? "",
    CLAUDE,
    "claude-bbbbbb",
  ]) {
    assert.equal(told.includes(id), false, id);
  }
});

test("a press uses one Codex reset by its id and reads the limits again", async () => {
  const { calls, cleared, press, spends, use } = world();
  const answer = outcome(await use(await press(CODEX)));
  assert.equal(answer.outcome, "reset");
  assert.deepEqual(
    answer.limits?.windows.map(({ leftPercent, windowMinutes }) => [
      windowMinutes,
      leftPercent,
    ]),
    [
      [300, 100],
      [10_080, 97],
    ]
  );
  const [spend] = spends();
  assert.equal(spend?.url, CONSUME_URL);
  assert.equal(spend.header["Chatgpt-Account-Id"], "acct-secret-id");
  const sent = decodeSent(spend.data);
  assert.equal(sent.credit_id, "credit_one");
  assert.match(sent.redeem_request_id ?? "", UUID);
  assert.equal(calls.at(-1)?.url, CODEX_USAGE_URL);
  assert.deepEqual(cleared, [{ auth_index: CODEX }]);
});

test.each([
  [CLAUDE, CLAIM_URL, said({ result: "already_used" }), "already_used"],
  [CLAUDE, CLAIM_URL, said({ result: "not_limited" }), "not_needed"],
  [CLAUDE, CLAIM_URL, said({ result: "cooldown" }), "cooldown"],
  [CLAUDE, CLAIM_URL, said({ result: "ineligible" }), "not_offered"],
  [CLAUDE, CLAIM_URL, said({ result: "unavailable" }), "no_answer"],
  [CLAUDE, CLAIM_URL, said({ result: "a_new_word" }), "no_answer"],
  [CLAUDE, CLAIM_URL, said({}, 401), "signed_out"],
  [CLAUDE, CLAIM_URL, said({}, 403), "not_allowed"],
  [CLAUDE, CLAIM_URL, said({}, 429), "rate_limited"],
  [CLAUDE, CLAIM_URL, said({}, 500), "no_answer"],
  [CLAUDE, CLAIM_URL, "unreachable", "no_answer"],
  [CODEX, CONSUME_URL, said({ code: "already_redeemed" }), "already_used"],
  [CODEX, CONSUME_URL, said({ code: "nothing_to_reset" }), "not_needed"],
  [CODEX, CONSUME_URL, said({ code: "no_credit" }), "not_offered"],
  [CODEX, CONSUME_URL, said("<html>"), "no_answer"],
  [
    CODEX,
    CONSUME_URL,
    { body: { error: "request failed" }, status: 502 },
    "no_answer",
  ],
  [
    CODEX,
    CONSUME_URL,
    { body: { error: "auth token not found" }, status: 400 },
    "signed_out",
  ],
] as const)(
  "%s at %s answering %j is %s, sent once",
  async (index, url, said_, expected) => {
    const { cleared, press, spends, use } = world({
      answers: { [url]: said_ },
    });
    const answer = outcome(await use(await press(index)));
    assert.equal(answer.outcome, expected);
    assert.equal(spends().length, 1);
    assert.equal(cleared.length, expected === "already_used" ? 1 : 0);
  }
);

test("a lost answer holds the account, is never sent again by itself, and a later press repeats its request id", async () => {
  const lost = world({ answers: { [CLAIM_URL]: "unreachable" } });
  const input = await lost.press(CLAUDE);
  assert.equal(outcome(await lost.use(input)).outcome, "no_answer");

  const held = await lost.account(CLAUDE);
  assert.ok(held.state === "read");
  assert.equal(held.unanswered?.at, new Date(FIXTURE_NOW).toISOString());
  assert.equal(
    held.unanswered?.heldUntil,
    new Date(FIXTURE_NOW + 3 * MINUTE).toISOString()
  );
  assert.ok(held.resets.every(({ offer }) => offer === undefined));
  assert.equal(refusal(await lost.use(input)), "busy");
  assert.equal(lost.spends().length, 1);

  // After a restart and the hold: the old question is no longer good, a fresh reading is.
  const later = world({ now: FIXTURE_NOW + 4 * MINUTE, state: lost.state });
  assert.equal(refusal(await later.use(input)), "changed");
  assert.deepEqual(later.spends(), []);
  const again = await later.press(CLAUDE);
  assert.equal(outcome(await later.use(again)).outcome, "reset");
  assert.equal(
    decodeSent(later.spends()[0]?.data).request_id,
    decodeSent(lost.spends()[0]?.data).request_id
  );
  const settled = await later.account(CLAUDE);
  assert.ok(settled.state === "read");
  assert.equal(settled.unanswered, undefined);
});

test("a lost answer for a reset that has since gone down by one is a new request", async () => {
  const lost = world({ answers: { [CLAIM_URL]: "unreachable" } });
  await lost.use(await lost.press(CLAUDE));
  const later = world({
    grants: [grant({ resets_left: 1 })],
    now: FIXTURE_NOW + 4 * MINUTE,
    state: lost.state,
  });
  await later.use(await later.press(CLAUDE));
  assert.notEqual(
    decodeSent(later.spends()[0]?.data).request_id,
    decodeSent(lost.spends()[0]?.data).request_id
  );
});

test("pressing twice at once sends once", async () => {
  const { press, run, spends } = world();
  const input = await press(CLAUDE);
  const both = await run(
    Effect.all(
      [
        Effect.result(call(resetUse, input)),
        Effect.result(call(resetUse, input)),
      ],
      {
        concurrency: 2,
      }
    )
  );
  assert.ok(both._tag === "Success");
  assert.deepEqual(both.success.map(({ _tag }) => _tag).toSorted(), [
    "Failure",
    "Success",
  ]);
  assert.equal(spends().length, 1);
});

test("two tabs, and two gateways on one state, use one reset between them", async () => {
  const first = world();
  const second = world({ state: first.state });
  const [one, two] = [await first.press(CLAUDE), await second.press(CLAUDE)];
  assert.deepEqual(one, two);
  assert.equal(outcome(await first.use(one)).outcome, "reset");
  // The vendor still says two are left here: the older question is refused all the same.
  assert.equal(refusal(await second.use(two)), "changed");
  assert.deepEqual(second.spends(), []);
});

test("another account under the same index is refused before anything is sent", async () => {
  const before = world();
  const claude = await before.press(CLAUDE);
  const codex = await before.press(CODEX);
  const after = world({
    files: [
      claudeActive,
      { ...codexIdle, id_token: { chatgpt_account_id: "someone-else" } },
    ],
    holder: "00000000-0000-4000-8000-000000000000",
    state: before.state,
  });
  assert.equal(refusal(await after.use(claude)), "account_changed");
  assert.equal(refusal(await after.use(codex)), "account_changed");
  assert.deepEqual(after.spends(), []);
});

test("another seat of the same ChatGPT workspace is another account", async () => {
  const before = world();
  const input = await before.press(CODEX);
  const after = world({
    files: [{ ...codexIdle, email: "colleague@example.com" }],
    state: before.state,
  });
  assert.equal(refusal(await after.use(input)), "account_changed");
  assert.deepEqual(after.spends(), []);
});

test.each([
  ["ended", { now: Date.parse("2026-03-21T00:00:00Z") }, "changed"],
  ["paused", { grants: [grant({ paused: true })] }, "changed"],
  [
    "now for another limit",
    { grants: [grant({ clears: ["five_hour"] })] },
    "changed",
  ],
  [
    "moved to another end",
    { grants: [grant({ ends_at: "2026-03-19T00:00:00Z" })] },
    "changed",
  ],
  ["used elsewhere", { grants: [grant({ resets_left: 1 })] }, "changed"],
  [
    "turned off",
    { files: [{ ...claudeActive, disabled: true }] },
    "account_unreadable",
  ],
  ["gone from the proxy", { files: [codexIdle] }, "account_gone"],
  [
    "unreadable",
    { answers: { [USAGE_URL]: said({}, 500) } },
    "account_unreadable",
  ],
] as const)(
  "a reset whose account or offer is %s by the press is not used",
  async (_name, change, reason) => {
    const before = world();
    const input = await before.press(CLAUDE);
    const after = world({ ...change, state: before.state });
    assert.equal(refusal(await after.use(input)), reason);
    assert.deepEqual(after.spends(), []);
  }
);

test("a pause the proxy would not clear is a warning, never a second use", async () => {
  const { press, spends, use } = world({
    resetQuota: { body: { error: "no" }, status: 500 },
  });
  const answer = outcome(await use(await press(CODEX)));
  assert.equal(answer.outcome, "reset");
  assert.equal(answer.warning, "cooldown_not_cleared");
  assert.equal(spends().length, 1);
});

test("a used reset stays a success when the limits cannot be read afterwards", async () => {
  const { press, use } = world({
    answers: { [CODEX_USAGE_URL]: said({}, 500) },
    credits: [credit()],
  });
  const answer = outcome(await use(await press(CODEX)));
  assert.equal(answer.outcome, "reset");
  assert.equal(answer.limits, undefined);
});
