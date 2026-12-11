// A pending approval is not an approval. Joining, changing tier, ending a membership, paying,
// buying, giving a membership, choosing a payment method, commenting, editing or deleting a comment,
// liking, messaging, posting in a chat and blocking spend the person's money, end what they paid
// for, or reach another person: one class, which goes ahead only on a person's recorded allow
// for exactly its arguments, used once. Nothing here is such an allow, and none of them reaches
// Patreon: a held call never runs; one let through by a standing rule, by the rules' permissive
// mode, or served with no guard at all fails with NotOffered, sending nothing.
import assert from "node:assert/strict";
import { test } from "node:test";

import { withConnect } from "connect/testing";
import { Effect, Layer } from "effect";
import { CallFailed, call, decide, guard, implement, serve } from "iii-effect";
import type { FunctionSpec } from "iii-effect";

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
  giftMembership,
  joinMembership,
  NotOffered,
  pay,
  sendChat,
  sendMessage,
} from "../src/contracts.ts";
import { makeFollower } from "../src/follow.ts";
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

/**
 * The worker with the rules answering `decision` under the guard, or with no guard at all, and
 * connect answering every request; `sent` is what reached connect.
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
    ...withConnect(Layer.mergeAll(worker, serve(rules)), identity(), {
      service: description,
    }),
  };
};

/** One write with arguments a person would approve: the call, and what it tells the rules. */
type Run = ReturnType<typeof serving>["run"];

const write = <I, O, E>(contract: FunctionSpec<I, O, E>, input: I) => ({
  /** Calls it; what it failed with, or "ran" when it did not fail. */
  attempt: async (run: Run): Promise<unknown> => {
    const result = await run(call(contract, input));
    return result._tag === "Failure" ? result.failure : "ran";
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
  [
    "patreon::memberships::check",
    "reads Patreon and raises the worker's own event",
  ],
  ["patreon::posts::check", "reads Patreon and raises the worker's own event"],
]);

await test("every write the worker registers is of the class, or named outside it with a reason", () => {
  const registered = [...functionsLive, ...watchingLive, makeFollower()]
    .map(({ spec }) => spec)
    .filter(({ internal, readOnly }) => readOnly !== true && internal !== true);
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

await test("the test calls every write of the class", () => {
  assert.deepEqual(
    WRITES.map(({ id }) => id).toSorted(),
    APPROVAL_WRITES.map(({ id }) => id).toSorted()
  );
});

await test("a held call never runs: a hold alone is no approval", async () => {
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
  assert.equal(sent.length, 0);
});

/** A call the rules let through, for whatever reason, is no approval: nothing is reached. */
const letThrough = async (name: string, decision: Decision | "no guard") => {
  await test(`a call let through by ${name} reaches nothing: it is no approval`, async () => {
    const { run, sent } = serving(decision);
    const results = await everyWrite(run);
    for (const failed of results) {
      assert.ok(failed instanceof NotOffered);
    }
    assert.equal(sent.length, 0);
  });
};

await letThrough("a standing rule", STANDING);
await letThrough("the rules' permissive mode", PERMISSIVE);
await letThrough("no guard at all", "no guard");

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
