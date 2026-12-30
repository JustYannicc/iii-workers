import assert from "node:assert/strict";

import { ConfigProvider, Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import { ask } from "../src/contracts.ts";
import { configuredOpens, OpensWith } from "../src/opens.ts";
import type { NeedYouItem } from "../src/stock-contracts.ts";
import { browser, reconcile, request, world } from "./world.ts";

const CONSOLE = "https://console.example.org";
const WAITS = "It waits for your answer in iii.";

const row = (
  id: string,
  kind: string,
  ref: NeedYouItem["ref"],
  root = "main 1"
): NeedYouItem => ({
  harness: "iii",
  id,
  kind,
  ref,
  root_session_id: root,
  session_id: `sub-of-${root}`,
  since_ms: 1000,
  summary: "Something waits",
});
const held = row("ny_held", "approval", { function_call_id: "c" });
const question = row("ny_question", "question", { question_id: "q" });
const action = row("ny_action", "action", { entry_ids: ["mac"] });

/** What notify was asked for, without its ids. */
const told = async (
  opens: Parameters<typeof world>[0],
  heldCalls: "chat" | "page"
) => {
  const { deliveries, mode, run } = world(opens);
  mode.opens = { console: CONSOLE, heldCalls };
  await run(browser, reconcile);
  return deliveries.map(({ deliveryId: _id, ...notice }) => notice);
};
const inChat = {
  body: WAITS,
  link: `${CONSOLE}/#/chat/main%201`,
  title: "A chat needs you",
};

test("a tap opens the chat something waits in, for a sub-agent the one it belongs to", async () => {
  assert.deepEqual(await told([question], "chat"), [inChat]);
  assert.deepEqual(await told([action], "chat"), [inChat]);
  assert.deepEqual(await told([held], "chat"), [inChat]);
});

test("a held call opens the decision page unless the chat is chosen, and the rest its chat", async () => {
  const [call_, asked] = await told([held, question], "page");
  assert.match(call_?.link ?? "", /^https:\/\/page\.example\.org\/decide\//u);
  assert.deepEqual(asked, inChat);
});

test("what has no chat opens the console", async () => {
  const { deliveries, mode, run } = world();
  mode.opens = { console: CONSOLE, heldCalls: "chat" };
  await run("drafts", call(ask, request));
  const [{ deliveryId: _id, ...notice } = {}] = deliveries;
  assert.deepEqual(notice, {
    body: WAITS,
    link: `${CONSOLE}/`,
    title: "Your Inbox needs you",
  });
});

test("a held call that opens its chat is told of once, also when the gate could not be read at first", async () => {
  const { deliveries, mode, run } = world([held]);
  mode.opens = { console: CONSOLE, heldCalls: "chat" };
  mode.gateDown = true;
  await run(browser, reconcile);
  mode.gateDown = false;
  await run(browser, reconcile);
  assert.deepEqual(
    deliveries.map(({ link }) => link),
    [inChat.link]
  );
});

test("the one repeat of a held call opens its chat as well", async () => {
  const { deliveries, mode, run } = world([held]);
  mode.opens = { console: CONSOLE, heldCalls: "chat" };
  mode.lost = true;
  await run(browser, reconcile);
  mode.lost = false;
  await run(
    browser,
    TestClock.setTime(10 * 60_000).pipe(Effect.andThen(reconcile))
  );
  assert.equal(deliveries.length, 2);
  assert.equal(
    deliveries[1]?.body,
    "This is a repeat. It still waits for you in iii."
  );
  assert.equal(deliveries[1]?.link, inChat.link);
});

test("a refused link leaves a message that says where to look", async () => {
  const { deliveries, mode, run } = world([question]);
  mode.opens = { console: CONSOLE, heldCalls: "chat" };
  mode.linkRefused = true;
  await run(browser, reconcile);
  const { deliveryId: _id, ...last } = deliveries.at(-1) ?? {};
  assert.deepEqual(last, {
    body: "Open Inbox in the console to review what is waiting.",
    title: "Your Inbox needs you",
  });
});

test("a held call whose link is refused is still said to be one, and its repeat to be a repeat", async () => {
  const { deliveries, mode, run } = world([held]);
  mode.opens = { console: CONSOLE, heldCalls: "chat" };
  mode.linkRefused = true;
  mode.lost = true;
  await run(browser, reconcile);
  await run(
    browser,
    TestClock.setTime(10 * 60_000).pipe(Effect.andThen(reconcile))
  );
  const plain = deliveries.filter(({ link }) => link === undefined);
  assert.deepEqual(
    plain.map(({ title }) => title),
    ["Approval requested", "Reminder: approval requested"]
  );
});

const read = async (env: Record<string, string>) =>
  await Effect.runPromise(
    Effect.gen(function* chosen() {
      return yield* OpensWith;
    }).pipe(
      Effect.provide(
        configuredOpens.pipe(
          Layer.provide(ConfigProvider.layer(ConfigProvider.fromUnknown(env)))
        )
      )
    )
  );

test("only an https origin and a known word count, and the chat needs a console", async () => {
  const page = { console: undefined, heldCalls: "page" };
  assert.deepEqual(await read({}), page);
  assert.deepEqual(await read({ INBOX_CONSOLE_URL: `${CONSOLE}/` }), {
    console: CONSOLE,
    heldCalls: "page",
  });
  assert.deepEqual(
    await read({ INBOX_CONSOLE_URL: CONSOLE, INBOX_HELD_CALLS_OPEN: "chat" }),
    { console: CONSOLE, heldCalls: "chat" }
  );
  for (const url of ["http://console.example.org", `${CONSOLE}/path`, "x"]) {
    // oxlint-disable-next-line no-await-in-loop -- one environment after the other.
    const got = await read({
      INBOX_CONSOLE_URL: url,
      INBOX_HELD_CALLS_OPEN: "chat",
    });
    assert.deepEqual(got, page, url);
  }
  assert.deepEqual(await read({ INBOX_HELD_CALLS_OPEN: "somewhere" }), page);
});
