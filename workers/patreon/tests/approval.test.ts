// A pending approval is not an approval. Joining, changing tier, ending a membership, paying,
// buying, giving a membership, choosing a payment method, commenting, editing or deleting a comment,
// liking, messaging, posting in a chat and blocking spend the person's money, end what they paid
// for, or reach another person: one class, marked onBehalf (person-approval, its gate standing in).
// Patreon's API offers none of them, so each refuses with NotOffered before anything is asked of
// the gate: a call held by approval-gate, let through by a standing rule, by the rules' permissive
// mode, with no guard at all, or with a person's exact allow refuses, spends no allow and sends
// nothing. A call the worker's own rules hold never runs.
import assert from "node:assert/strict";
import { test } from "node:test";

import { withConnect } from "connect/testing";
import { Effect, Layer, Schema } from "effect";
import { CallFailed, call, decide, guard, implement, serve } from "iii-effect";
import type { FunctionSpec } from "iii-effect";
import { requirePersonApproval } from "person-approval";
import { describeContract } from "person-approval/contract";
import { GateStandIn } from "person-approval/testing";
import type { Mode } from "person-approval/testing";

import {
  APPROVAL_WRITES,
  block,
  choosePaymentMethod,
  deleteComment,
  setLike,
  unblock,
  updateComment,
  updateNotificationSettings,
  buy,
  cancelMembership,
  changeTier,
  createComment,
  describeJoinMembership,
  giftMembership,
  joinMembership,
  NeedsPersonApproval,
  NotOffered,
  pay,
  sendChat,
  sendMessage,
} from "../src/contracts.ts";
import { membershipEvents } from "../src/follow.ts";
import { functionsLive } from "../src/functions.ts";
import { watchingLive } from "../src/watching.ts";
import { description, identity, served } from "./fixtures.ts";

type Decision = typeof decide.output.Type;

const HOLD: Decision = {
  decision: "hold",
  evaluated: ["patreon-writes:hold"],
  reason: "it acts in the person's name",
  rule: "patreon-writes",
  sentence: "A person approves what spends money or speaks for them.",
};

/** A rule someone set to let these through every time. */
const STANDING: Decision = {
  decision: "continue",
  evaluated: ["always-allow:continue"],
  reason: "a person chose to always allow it",
  rule: "always-allow",
  sentence: "Always allow Patreon.",
};

/** The rules in mode off: every call continues, no rule asked. */
const PERMISSIVE: Decision = {
  decision: "continue",
  evaluated: [],
  reason: "the rules are off",
  sentence: "Every call continues.",
};

// approval-gate with receipts, standing in: a person's allow leaves one for exactly the arguments
// of one call, as the gate keeps it.
const gate = new GateStandIn();

/** A call made from the test stands for the agent harness releasing a held call of this session. */
const fromSession = { metadata: { __harness_session: "s_1" } };

/**
 * The worker with the rules answering `decision` under the guard, or with no guard at all, the
 * gate standing in, and connect answering every request; `sent` is what reached connect.
 */
const serving = (decision: Decision | "no guard") => {
  const asked: (string | undefined)[] = [];
  const rules = implement(decide, (question) =>
    Effect.sync(() => {
      asked.push(question.facts.effect);
      return decision === "no guard" ? PERMISSIVE : decision;
    })
  );
  const worker =
    decision === "no guard"
      ? served()
      : served().pipe(Layer.provide(guard({ timeout: "1 second" })));
  return {
    asked,
    ...withConnect(
      Layer.mergeAll(worker, serve(rules, gate.consume)),
      identity(),
      { caller: { worker: "harness" }, service: description }
    ),
  };
};

/** One write with arguments a person would approve: the call, and what it tells the rules. */
type Run = ReturnType<typeof serving>["run"];

const write = <I, O, E>(contract: FunctionSpec<I, O, E>, input: I) => ({
  /** approval-gate decides this call, in the test's session; only a person's allow leaves a receipt. */
  decide: (mode: Mode) => {
    gate.decide(
      mode,
      "s_1",
      contract.id,
      Schema.encodeSync(contract.json.input)(input)
    );
  },
  /** Calls it; what it failed with, or "ran" when it did not fail. */
  attempt: async (run: Run): Promise<unknown> => {
    const result = await run(call(contract, input, fromSession));
    return result._tag === "Failure" ? result.failure : "ran";
  },
  /** What the person approving it reads. */
  describe: async (run: Run) => {
    const result = await run(
      call(describeContract(contract), { arguments: input })
    );
    assert.ok(result._tag === "Success");
    return result.success.summary;
  },
  facts: () => contract.guarding?.facts({ ...input, account: "personal" }),
  id: contract.id,
  readOnly: contract.readOnly,
});

const WRITES = [
  write(joinMembership, { campaign_id: "101", tier_id: "t1" }),
  write(changeTier, { amount_cents: 1000, campaign_id: "101" }),
  write(cancelMembership, { campaign_id: "101" }),
  write(pay, { campaign_id: "101" }),
  write(buy, { campaign_id: "101", product_id: "p1" }),
  write(giftMembership, { campaign_id: "101", months: 3, tier_id: "t1" }),
  write(createComment, { body: "Thanks!", post_id: "9" }),
  write(sendMessage, { body: "Hello", campaign_id: "101" }),
  write(choosePaymentMethod, { payment_method_id: "pm1" }),
  write(updateComment, { body: "Thanks again!", comment_id: "k1" }),
  write(deleteComment, { comment_id: "k1" }),
  write(setLike, { liked: true, post_id: "9" }),
  write(sendChat, { body: "Hi all", chat_id: "c1" }),
  write(block, { user_id: "u2" }),
  write(unblock, { user_id: "u2" }),
];

/** Each write once; what each failed with. */
const everyWrite = async (run: Run) =>
  await Promise.all(WRITES.map(async ({ attempt }) => await attempt(run)));

/** Writes that are not of the class, and why: they spend nothing and reach no one. */
const OUTSIDE = new Map([
  [
    "patreon::notification-settings::update",
    "changes only how the person hears from Patreon",
  ],
]);

await test("every write the worker registers is of the class, or named outside it with a reason", () => {
  const registered = [
    ...[...functionsLive, ...watchingLive].map(({ spec }) => spec),
    membershipEvents.spec,
    membershipEvents.reset,
  ].filter(({ internal, readOnly }) => readOnly !== true && internal !== true);
  const inClass = new Set(APPROVAL_WRITES.map(({ id }) => id));
  for (const { id } of registered) {
    assert.ok(
      inClass.has(id) || OUTSIDE.has(id),
      `${id} is a write outside the class with no reason given`
    );
  }
  for (const id of inClass) {
    assert.ok(
      registered.some((spec) => spec.id === id),
      `${id} is in the class but not registered`
    );
  }
});

await test("exactly the class spends or sends, each refusing with its describe function served", () => {
  const all = [
    ...[...functionsLive, ...watchingLive].map(({ spec }) => spec),
    membershipEvents.spec,
    membershipEvents.reset,
  ];
  // The class is what asks the person: spends and sends. The watching layer's own writes
  // (patreon::watching::…) change only the person's own lists and state, as its contract says.
  const marked = all.filter(
    ({ onBehalf }) => onBehalf === "spends" || onBehalf === "sends"
  );
  assert.deepEqual(
    marked.map(({ id }) => id).toSorted(),
    APPROVAL_WRITES.map(({ id }) => id).toSorted()
  );
  for (const { id, onBehalf, readOnly } of all) {
    if (id.startsWith("patreon::watching::") && readOnly !== true) {
      assert.equal(onBehalf, "nobody_else", id);
    }
  }
  // The other marked writes reach nobody else: the event's poll, its reset and the person's own
  // settings.
  assert.deepEqual(
    all
      .flatMap(({ id, onBehalf }) =>
        onBehalf === "nobody_else" && !id.startsWith("patreon::watching::")
          ? [id]
          : []
      )
      .toSorted(),
    [
      "patreon::notification-settings::update",
      "patreon::on-membership::poll",
      "patreon::on-membership::poll::reset",
    ]
  );
  for (const { approvalDescribe, id, refuses } of marked) {
    assert.ok(refuses !== undefined && refuses !== "", id);
    assert.equal(approvalDescribe, `${id}::describe`);
    assert.ok(
      all.some((spec) => spec.id === approvalDescribe),
      `${approvalDescribe} is not served`
    );
  }
});

await test("the test calls every write of the class", () => {
  assert.deepEqual(
    WRITES.map(({ id }) => id).toSorted(),
    APPROVAL_WRITES.map(({ id }) => id).toSorted()
  );
});

await test("a call the worker's rules hold never runs", async () => {
  gate.clear();
  const { asked, run, sent } = serving(HOLD);
  const results = await everyWrite(run);
  for (const failed of results) {
    assert.ok(failed instanceof CallFailed);
    assert.equal(failed.code, "held");
  }
  assert.deepEqual(
    asked,
    Array.from({ length: WRITES.length }, () => "write")
  );
  assert.deepEqual(gate.asked, []);
  assert.equal(sent.length, 0);
});

/**
 * However the call got through, each write refuses with NotOffered before approval-gate is asked:
 * the gate never sees it, no allow is spent, and nothing reaches connect.
 */
const refusesFirst = async (
  name: string,
  decision: Decision | "no guard",
  mode?: Mode
) => {
  await test(`a call through ${name} refuses with NotOffered, asking the gate nothing`, async () => {
    gate.clear();
    if (mode !== undefined) {
      for (const each of WRITES) {
        each.decide(mode);
      }
    }
    const kept = gate.size;
    const { run, sent } = serving(decision);
    const results = await everyWrite(run);
    for (const failed of results) {
      assert.ok(failed instanceof NotOffered);
    }
    assert.deepEqual(gate.asked, []);
    assert.equal(gate.size, kept);
    assert.equal(sent.length, 0);
  });
};

await refusesFirst("approval-gate's hold", "no guard", "hold");
await refusesFirst("a standing rule", STANDING);
await refusesFirst("the rules' permissive mode", PERMISSIVE);
await refusesFirst("no guard at all", "no guard");
await refusesFirst("a person's exact allow", "no guard", "person_allows");

await test("every write tells the rules it writes, for the account it names", () => {
  for (const { facts, readOnly } of WRITES) {
    assert.deepEqual(facts(), { account: "personal", effect: "write" });
    assert.notEqual(readOnly, true);
  }
});

await test("changing notification settings is a write the rules hold, outside that class, and refuses", async () => {
  assert.ok(
    !APPROVAL_WRITES.some(({ id }) => id === updateNotificationSettings.id)
  );
  assert.deepEqual(
    updateNotificationSettings.guarding?.facts({
      account: "personal",
      topic: "new posts",
    }),
    { account: "personal", effect: "write" }
  );
  const { run, sent } = serving("no guard");
  const result = await run(
    call(updateNotificationSettings, { email: false, topic: "new posts" })
  );
  assert.ok(result._tag === "Failure" && result.failure instanceof NotOffered);
  assert.equal(sent.length, 0);
});

await test("the person deciding reads what each write would do, and for which account", async () => {
  const { run } = serving("no guard");
  const lines = await Promise.all(
    WRITES.map(async (each) => await each.describe(run))
  );
  for (const [index, line] of lines.entries()) {
    assert.match(line, /the default Patreon account$/u, WRITES[index]?.id);
  }
  const joining = await run(
    call(describeJoinMembership, {
      arguments: {
        account: "personal",
        amount_cents: 500,
        campaign_id: "101",
        tier_id: "t1",
      },
    })
  );
  assert.ok(joining._tag === "Success");
  assert.equal(
    joining.success.summary,
    "Join creator campaign 101 at tier t1, paying 5.00 in the campaign's currency each period, from Patreon account personal"
  );
});

await test("a write's contract goes through requirePersonApproval: an exact allow is spent once", async () => {
  // The handlers refuse before this line runs, so the test runs it on patreon::payments::create's
  // own contract with the refusal out of the way.
  gate.clear();
  const input = { campaign_id: "101" };
  gate.allow(pay, input, "s_1");
  const approved = implement(pay, () =>
    Effect.gen(function* approvedPay() {
      yield* requirePersonApproval(pay);
      return {
        amount_cents: 0,
        campaign_id: input.campaign_id,
        status: "approved",
      };
    })
  );
  const { run, sent } = withConnect(serve(approved, gate.consume), identity(), {
    caller: { worker: "harness" },
    service: description,
  });
  const first = await run(call(pay, input, fromSession));
  assert.ok(first._tag === "Success");
  assert.equal(gate.size, 0);
  const second = await run(call(pay, input, fromSession));
  assert.ok(
    second._tag === "Failure" &&
      second.failure instanceof NeedsPersonApproval &&
      second.failure.reason === "allow_used"
  );
  assert.equal(sent.length, 0);
});
