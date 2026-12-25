import assert from "node:assert/strict";

import { ConfigProvider, Effect, Layer } from "effect";
import { call } from "iii-effect";
import { heldCallDeliveryIds } from "notify/inbox-ids";
import { test } from "vitest";

import { ChatNotice, configuredChatNotice } from "../src/chat-notice.ts";
import { ask, list } from "../src/contracts.ts";
import type { AskEntry, NeedYouItem } from "../src/stock-contracts.ts";
import { browser, reconcile, request, world } from "./world.ts";

const row = (
  id: string,
  kind: string,
  ref: NeedYouItem["ref"],
  session = `s-${id}`
) => ({
  harness: "iii",
  id,
  kind,
  ref,
  root_session_id: session,
  session_id: session,
  since_ms: 1000,
  summary: "Something waits",
});
const question = row("ny_question", "question", { question_id: "q" });
const expired = row("ny_expired", "question", { question_id: "old" });
const permission = row("ny_permission", "permission", { question_id: "p" });
const later = row("ny_later", "a-kind-of-later", {});
const chatCards = [question, expired, permission, later];
const held = row("ny_held", "approval", { function_call_id: "c" });
const unnamed = row("ny_unnamed", "approval", {});
const outside = row(
  "ny_outside",
  "approval",
  { function_call_id: "o" },
  `out_${"0a".repeat(16)}`
);
// No chat tells of what came from outside iii's chats, whatever kind it is.
const outsideCard = row(
  "ny_outside_card",
  "permission",
  {},
  `out_${"0b".repeat(16)}`
);
// A kind this Inbox does not know, but it names a call.
const laterCall = row("ny_later_call", "held-in-a-new-way", {
  function_call_id: "l",
});
const calls = [held, unnamed, outside, outsideCard, laterCall];

const entry = (
  source: ReturnType<typeof row>,
  question_id: string,
  state: string
): AskEntry => ({
  about: { class: "choice" },
  asked_at: 1000,
  question_id,
  questions: [
    { header: "Draft", multi_select: false, options: [], question: "Which?" },
  ],
  session_id: source.session_id,
  state,
});
const asks = [entry(question, "q", "open"), entry(expired, "old", "expired")];

const waitingWorld = (chatNotice: boolean) => {
  const made = world([...chatCards, ...calls]);
  made.asks.push(...asks);
  made.mode.chatNotice = chatNotice;
  return made;
};

test("by default Inbox tells of everything that waits, in a chat or not", async () => {
  const { run, notices } = waitingWorld(false);
  await run(browser, reconcile);
  assert.equal(notices.length, chatCards.length + calls.length);
});

test("once chats tell of their own cards, Inbox tells of held calls alone, and still lists the rest", async () => {
  const { run, deliveries, notices } = waitingWorld(true);
  await run(browser, reconcile);
  assert.equal(notices.length, calls.length);
  const sent = new Set(deliveries.map((each) => each.deliveryId));
  for (const each of [held, outside]) {
    assert.ok(
      heldCallDeliveryIds({ askedAt: each.since_ms, id: each.id }).some((id) =>
        sent.has(id)
      )
    );
  }
  const { items } = await run(browser, call(list, { scope: "all" }));
  assert.equal(items.length, chatCards.length + calls.length);
});

test("a held call the gate cannot be read about is told of all the same", async () => {
  const { run, mode, notices } = waitingWorld(true);
  mode.gateDown = true;
  await run(browser, reconcile);
  assert.equal(notices.length, calls.length);
});

test("an automation's question has no chat, so Inbox tells of it", async () => {
  const { run, mode, notices } = world();
  mode.chatNotice = true;
  await run("drafts", call(ask, request));
  assert.deepEqual(notices, ["Your Inbox needs you"]);
});

test("turned off again, Inbox tells once of each card that still waits", async () => {
  const { run, mode, notices } = waitingWorld(true);
  await run(browser, reconcile);
  mode.chatNotice = false;
  await run(browser, reconcile);
  await run(browser, reconcile);
  assert.equal(notices.length, chatCards.length + calls.length);
});

const read = async (env: Record<string, string>) =>
  await Effect.runPromise(
    Effect.gen(function* chosen() {
      return yield* ChatNotice;
    }).pipe(
      Effect.provide(
        configuredChatNotice.pipe(
          Layer.provide(ConfigProvider.layer(ConfigProvider.fromUnknown(env)))
        )
      )
    )
  );

test("only a clear yes in the environment turns it on", async () => {
  assert.equal(await read({}), false);
  assert.equal(await read({ INBOX_CHAT_NOTICE: "true" }), true);
  assert.equal(await read({ INBOX_CHAT_NOTICE: "false" }), false);
  assert.equal(await read({ INBOX_CHAT_NOTICE: "perhaps" }), false);
});
