import assert from "node:assert/strict";

import { Effect, Fiber, Schema } from "effect";
import { TestClock } from "effect/testing";
import { call, waitFor } from "iii-effect";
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
  LATER,
  ORG,
  PROFILE_URL,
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
    const { changes, cleared, press, spends, use } = world({
      answers: { [url]: said_ },
    });
    const answer = outcome(await use(await press(index)));
    assert.equal(answer.outcome, expected);
    assert.equal(spends().length, 1);
    assert.equal(cleared.length, expected === "already_used" ? 1 : 0);
    // Where it was used, or may have been, the forecast waits for the next reading.
    assert.equal(
      changes.has("main"),
      expected === "already_used" || expected === "no_answer"
    );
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

const requestOf = (seen: ReturnType<typeof world>) =>
  decodeSent(seen.spends()[0]?.data).request_id;

test.each([
  ["cooldown", said({ result: "cooldown" })],
  ["not_needed", said({ result: "not_limited" })],
  ["not_offered", said({ result: "ineligible" })],
  ["rate_limited", said({}, 429)],
] as const)(
  "a later press told %s keeps the unanswered one open, with its request id",
  async (told, answer) => {
    const lost = world({ answers: { [CLAIM_URL]: "unreachable" } });
    await lost.use(await lost.press(CLAUDE));
    const second = world({
      answers: { [CLAIM_URL]: answer },
      now: FIXTURE_NOW + 4 * MINUTE,
      state: lost.state,
    });
    assert.deepEqual(outcome(await second.use(await second.press(CLAUDE))), {
      earlier: new Date(FIXTURE_NOW).toISOString(),
      outcome: told,
      provider: "claude",
    });
    const row = await second.account(CLAUDE);
    assert.ok(row.state === "read");
    assert.deepEqual(row.unanswered, {
      at: new Date(FIXTURE_NOW).toISOString(),
    });
    const third = world({
      now: FIXTURE_NOW + 5 * MINUTE,
      state: lost.state,
    });
    assert.equal(
      outcome(await third.use(await third.press(CLAUDE))).outcome,
      "reset"
    );
    assert.equal(requestOf(second), requestOf(lost));
    assert.equal(requestOf(third), requestOf(lost));
    const settled = await third.account(CLAUDE);
    assert.ok(settled.state === "read");
    assert.equal(settled.unanswered, undefined);
  }
);

test("using another reset in between does not lose the unanswered one", async () => {
  const session = grant({
    clears: ["five_hour"],
    ends_at: "2026-03-19T00:00:00Z",
    id: "grant_session",
    resets_left: 1,
  });
  const lost = world({ answers: { [CLAIM_URL]: "unreachable" } });
  await lost.use(await lost.press(CLAUDE));
  const other = world({
    grants: [grant(), session],
    now: FIXTURE_NOW + 4 * MINUTE,
    state: lost.state,
  });
  await other.use(await other.press(CLAUDE));
  assert.match(other.spends()[0]?.data ?? "", /grant_session/u);
  assert.notEqual(requestOf(other), requestOf(lost));
  const later = world({ now: FIXTURE_NOW + 5 * MINUTE, state: lost.state });
  const row = await later.account(CLAUDE);
  assert.ok(row.state === "read");
  assert.equal(row.unanswered?.at, new Date(FIXTURE_NOW).toISOString());
  await later.use(await later.press(CLAUDE));
  assert.equal(requestOf(later), requestOf(lost));
});

test("only a reset that may be the unanswered one keeps its warning up", async () => {
  const lost = world({ answers: { [CLAIM_URL]: "unreachable" } });
  await lost.use(await lost.press(CLAUDE));
  const session = grant({ clears: ["five_hour"], id: "grant_session" });
  const warned = async (...grants: Schema.JsonArray) => {
    const row = await world({
      grants,
      now: FIXTURE_NOW + 4 * MINUTE,
      state: lost.state,
    }).account(CLAUDE);
    assert.ok(row.state === "read");
    return row.unanswered !== undefined;
  };
  assert.equal(await warned(session, { id: "grant_week" }), true);
  assert.equal(await warned(session, { id: 4 }), true);
  assert.equal(await warned(session, { id: "grant_new_kind" }), false);
  assert.equal(await warned(session), false);
  // One fewer than when it was sent: the vendor took it.
  assert.equal(await warned(grant({ resets_left: 1 })), false);
});

test.each([
  ["being redeemed", { status: "redeeming" }, true],
  ["of an unknown kind", { reset_type: "something_new" }, true],
  [
    "gone, beside another unreadable one",
    { id: "new", reset_type: "something_new" },
    false,
  ],
  ["redeemed", { status: "redeemed" }, false],
] as const)(
  "an unanswered use of a credit now %s: warned of is %s",
  async (_name, fields, expected) => {
    const lost = world({ answers: { [CONSUME_URL]: "unreachable" } });
    await lost.use(await lost.press(CODEX));
    const row = await world({
      credits: [credit(fields), credit({ id: "other" })],
      now: FIXTURE_NOW + 4 * MINUTE,
      state: lost.state,
    }).account(CODEX);
    assert.ok(row.state === "read");
    assert.equal(row.unanswered !== undefined, expected);
  }
);

test("a credit still being redeemed after its end keeps the warning, one of an unknown status does not", async () => {
  const lost = world({
    answers: { [CONSUME_URL]: "unreachable" },
    credits: [credit({ expires_at: END_SOON })],
  });
  await lost.use(await lost.press(CODEX));
  const { state } = lost;
  const seen = async (status: string) => {
    const later = world({
      answers: { [CONSUME_URL]: said({ code: "nothing_to_reset" }) },
      credits: [credit({ expires_at: END_SOON, status }), OTHER_CREDIT],
      now: FIXTURE_NOW + HALF_HOUR,
      state,
    });
    const row = await later.account(CODEX);
    assert.ok(row.state === "read");
    const told = outcome(await later.use(await later.press(CODEX)));
    return [row.unanswered !== undefined, told.earlier !== undefined];
  };
  assert.deepEqual(await seen("redeeming"), [true, true]);
  assert.deepEqual(await seen("expired"), [false, false]);
});

test("a later press keeps the end it read, so an entry without an id still warns of a use whose end moved", async () => {
  const lost = world({
    answers: { [CONSUME_URL]: "unreachable" },
    credits: [credit({ expires_at: END_SOON })],
  });
  await lost.use(await lost.press(CODEX));
  const { state } = lost;
  const again = world({
    answers: { [CONSUME_URL]: said({ code: "nothing_to_reset" }) },
    now: FIXTURE_NOW + HALF_HOUR,
    state,
  });
  await again.use(await again.press(CODEX));
  const row = await world({
    credits: [{ id: 4 }, OTHER_CREDIT],
    now: FIXTURE_NOW + 2 * HALF_HOUR,
    state,
  }).account(CODEX);
  assert.ok(row.state === "read");
  // Still the time of the use nobody answered, not of the later press.
  assert.equal(row.unanswered?.at, new Date(FIXTURE_NOW).toISOString());
});

test("a press that used nothing names no earlier use whose reset is not listed", async () => {
  const lost = world({ answers: { [CLAIM_URL]: "unreachable" } });
  await lost.use(await lost.press(CLAUDE));
  const other = world({
    answers: { [CLAIM_URL]: said({ result: "cooldown" }) },
    grants: [grant({ clears: ["five_hour"], id: "grant_session" })],
    now: FIXTURE_NOW + 4 * MINUTE,
    state: lost.state,
  });
  assert.deepEqual(outcome(await other.use(await other.press(CLAUDE))), {
    outcome: "cooldown",
    provider: "claude",
  });
});

test("a reset whose end the vendor moves keeps its unanswered use and its request id", async () => {
  const end = FIXTURE_NOW + 2 * MINUTE;
  const lost = world({
    answers: { [CLAIM_URL]: "unreachable" },
    grants: [grant({ ends_at: new Date(end).toISOString() })],
  });
  await lost.use(await lost.press(CLAUDE));
  const moved = world({
    answers: { [CLAIM_URL]: said({ result: "not_limited" }) },
    now: end + 2 * MINUTE,
    state: lost.state,
  });
  assert.equal(
    outcome(await moved.use(await moved.press(CLAUDE))).earlier,
    new Date(FIXTURE_NOW).toISOString()
  );
  assert.equal(requestOf(moved), requestOf(lost));
  const row = await moved.account(CLAUDE);
  assert.ok(row.state === "read");
  assert.equal(row.unanswered?.at, new Date(FIXTURE_NOW).toISOString());
});

test("using another reset after a moved end keeps the unanswered use of the first", async () => {
  const end = FIXTURE_NOW + 2 * MINUTE;
  const lost = world({
    answers: { [CLAIM_URL]: "unreachable" },
    grants: [grant({ ends_at: new Date(end).toISOString() })],
  });
  await lost.use(await lost.press(CLAUDE));
  const sooner = grant({
    clears: ["five_hour"],
    ends_at: "2026-03-19T00:00:00Z",
    id: "grant_session",
  });
  const other = world({
    grants: [grant(), sooner],
    now: end + 2 * MINUTE,
    state: lost.state,
  });
  await other.use(await other.press(CLAUDE));
  assert.match(other.spends()[0]?.data ?? "", /grant_session/u);
  const later = world({ now: end + 6 * MINUTE, state: lost.state });
  await later.use(await later.press(CLAUDE));
  assert.equal(requestOf(later), requestOf(lost));
});

test.each([
  ["a credit with a status nobody knows", credit({ status: "expired" })],
  ["one without an id", { id: 4 }],
])(
  "no warning stays up for a reset that has ended, beside %s",
  async (_name, listed) => {
    const lost = world({ answers: { [CONSUME_URL]: "unreachable" } });
    await lost.use(await lost.press(CODEX));
    const row = await world({
      credits: [listed, credit({ expires_at: null, id: "other" })],
      now: Date.parse("2026-04-20T00:00:00Z"),
      state: lost.state,
    }).account(CODEX);
    assert.ok(row.state === "read");
    assert.equal(row.unanswered, undefined);
  }
);

test.each(["redeeming", "unknown", undefined])(
  "a credit listed as %s while another is used is still open afterwards, with its request id",
  async (status) => {
    const other = credit({ expires_at: "2026-03-22T00:00:00Z", id: "other" });
    const lost = world({
      answers: { [CONSUME_URL]: "unreachable" },
      credits: [credit(), other],
    });
    await lost.use(await lost.press(CODEX));
    const between = world({
      credits: status === undefined ? [other] : [credit({ status }), other],
      now: FIXTURE_NOW + 4 * MINUTE,
      state: lost.state,
    });
    const meanwhile = await between.account(CODEX);
    assert.ok(meanwhile.state === "read");
    assert.equal(meanwhile.unanswered !== undefined, status !== undefined);
    await between.use(await between.press(CODEX));
    assert.equal(decodeSent(between.spends()[0]?.data).credit_id, "other");
    const back = world({ now: FIXTURE_NOW + 8 * MINUTE, state: lost.state });
    const row = await back.account(CODEX);
    assert.ok(row.state === "read");
    assert.equal(row.unanswered?.at, new Date(FIXTURE_NOW).toISOString());
    await back.use(await back.press(CODEX));
    assert.equal(
      decodeSent(back.spends()[0]?.data).redeem_request_id,
      decodeSent(lost.spends()[0]?.data).redeem_request_id
    );
  }
);

test("two unanswered uses are both kept, each until its own reset is used", async () => {
  const session = grant({
    clears: ["five_hour"],
    ends_at: "2026-03-19T00:00:00Z",
    id: "grant_session",
    resets_left: 1,
  });
  const lose = { answers: { [CLAIM_URL]: "unreachable" } } as const;
  const week = world(lose);
  await week.use(await week.press(CLAUDE));
  const { state } = week;
  const both = world({
    ...lose,
    grants: [grant(), session],
    now: FIXTURE_NOW + 4 * MINUTE,
    state,
  });
  await both.use(await both.press(CLAUDE));
  const first = world({
    grants: [session],
    now: FIXTURE_NOW + 8 * MINUTE,
    state,
  });
  await first.use(await first.press(CLAUDE));
  assert.equal(requestOf(first), requestOf(both));
  const second = world({ now: FIXTURE_NOW + 9 * MINUTE, state });
  const row = await second.account(CLAUDE);
  assert.ok(row.state === "read");
  assert.equal(row.unanswered?.at, new Date(FIXTURE_NOW).toISOString());
  await second.use(await second.press(CLAUDE));
  assert.equal(requestOf(second), requestOf(week));
});

const HALF_HOUR = 30 * MINUTE;
const END_SOON = new Date(FIXTURE_NOW + 2 * MINUTE).toISOString();
const OTHER_CREDIT = credit({ expires_at: null, id: "other" });
const OTHER_GRANT = grant({ clears: ["five_hour"], id: "grant_session" });

test.each([
  ["being redeemed", CODEX, [credit({ status: "redeeming" })], true],
  ["unreadable", CODEX, [credit({ reset_type: "something_new" })], true],
  ["missing", CODEX, [], false],
  ["unreadable", CLAUDE, [{ id: "grant_week" }], true],
  ["missing", CLAUDE, [], false],
] as const)(
  "an unanswered use outlives its first end while its reset is %s for %s and another is used",
  async (_name, index, listed, warned) => {
    const codex = index === CODEX;
    const url = codex ? CONSUME_URL : CLAIM_URL;
    const sentId = (seen: ReturnType<typeof world>) => {
      const sent = decodeSent(seen.spends()[0]?.data);
      return codex ? sent.redeem_request_id : sent.request_id;
    };
    const lost = world({
      answers: { [url]: "unreachable" },
      credits: [credit({ expires_at: END_SOON })],
      grants: [grant({ ends_at: END_SOON })],
    });
    await lost.use(await lost.press(index));
    const { state } = lost;
    const between = world({
      answers: {
        [CLAIM_URL]: said({ result: "cooldown" }),
        [CONSUME_URL]: said({ code: "nothing_to_reset" }),
      },
      credits: [...(codex ? listed : []), OTHER_CREDIT],
      grants: [...(codex ? [] : listed), OTHER_GRANT],
      now: FIXTURE_NOW + HALF_HOUR,
      state,
    });
    const meanwhile = await between.account(index);
    assert.ok(meanwhile.state === "read");
    assert.equal(meanwhile.unanswered !== undefined, warned);
    const told = outcome(await between.use(await between.press(index)));
    assert.equal(told.earlier !== undefined, warned);
    assert.notEqual(sentId(between), sentId(lost));
    const back = world({ now: FIXTURE_NOW + 2 * HALF_HOUR, state });
    const row = await back.account(index);
    assert.ok(row.state === "read");
    assert.equal(row.unanswered?.at, new Date(FIXTURE_NOW).toISOString());
    await back.use(await back.press(index));
    assert.equal(sentId(back), sentId(lost));
  }
);

const warnedOf = async (expires: string | null) => {
  const lost = world({
    answers: { [CONSUME_URL]: "unreachable" },
    credits: [credit({ expires_at: expires })],
  });
  await lost.use(await lost.press(CODEX));
  const later = world({
    answers: { [CONSUME_URL]: said({ code: "nothing_to_reset" }) },
    credits: [{ id: 4 }, OTHER_CREDIT],
    now: FIXTURE_NOW + HALF_HOUR,
    state: lost.state,
  });
  const row = await later.account(CODEX);
  assert.ok(row.state === "read");
  const told = outcome(await later.use(await later.press(CODEX)));
  return [row.unanswered !== undefined, told.earlier !== undefined];
};

test("an entry without an id warns of a use without an end, and of one with an end only until then", async () => {
  assert.deepEqual(await warnedOf(null), [true, true]);
  assert.deepEqual(await warnedOf(LATER), [true, true]);
  assert.deepEqual(await warnedOf(END_SOON), [false, false]);
});

test("a vendor that never answers is no_answer, but only after the proxy's own wait", async () => {
  const silent = world({ answers: { [CLAIM_URL]: "silent" } });
  const input = await silent.press(CLAUDE);
  const waited = await silent.run(
    Effect.gen(function* waitForVendor() {
      const press = yield* Effect.forkChild(call(resetUse, input));
      yield* waitFor("the send", () => silent.spends().length === 1);
      yield* TestClock.adjust("61 seconds");
      const early = press.pollUnsafe() !== undefined;
      yield* TestClock.adjust("5 seconds");
      return { early, result: yield* Fiber.join(press) };
    })
  );
  assert.ok(waited._tag === "Success", JSON.stringify(waited));
  assert.equal(waited.success.early, false);
  assert.equal(waited.success.result.outcome, "no_answer");
  assert.equal(silent.spends().length, 1);
});

test("the hold counts from the send, however long the vendor took to be read before it", async () => {
  const profile = {
    account: { uuid: "99999999-8888-4777-8666-555555555555" },
    organization: { name: "Example", uuid: ORG },
  };
  const first = world();
  const input = await first.press(CLAUDE);
  const slow = world({
    answers: {
      [CLAIM_URL]: "unreachable",
      [PROFILE_URL]: said(profile, 200, 4),
    },
    state: first.state,
  });
  const pressed = await slow.run(
    Effect.gen(function* pressSlowly() {
      const press = yield* Effect.forkChild(call(resetUse, input));
      yield* waitFor("the profile read", () => slow.calls.length === 1);
      yield* TestClock.adjust("4 seconds");
      return yield* Fiber.join(press);
    })
  );
  assert.ok(pressed._tag === "Success", JSON.stringify(pressed));
  const row = await world({ state: first.state }).account(CLAUDE);
  assert.ok(row.state === "read");
  assert.equal(row.unanswered?.at, new Date(FIXTURE_NOW + 4000).toISOString());
});

test("an account replaced between the list and its profile is refused at the press", async () => {
  // The question's read: the old address from the list, the new account from the vendor.
  const holder = "00000000-0000-4000-8000-000000000000";
  const between = world({ holder });
  const input = await between.press(CLAUDE);
  const after = world({
    files: [{ ...claudeActive, email: "someone-else@example.com" }],
    holder,
    state: between.state,
  });
  assert.equal(refusal(await after.use(input)), "account_changed");
  assert.deepEqual(after.spends(), []);
});
