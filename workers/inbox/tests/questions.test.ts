import assert from "node:assert/strict";

import { Effect, Result } from "effect";
import { TestClock } from "effect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  answer,
  ask,
  get,
  list,
  raised,
  refresh,
  settled,
  take,
} from "../src/contracts.ts";
import { barrier, browser, reconcile, reply, request, world } from "./world.ts";

test("a request id belongs to one asker and immutable question, even after a restart", async () => {
  const { run, notices } = world();
  const item = await run("drafts", call(ask, request));
  assert.deepEqual(await run("drafts", call(ask, request)), item);
  assert.equal(item.asker, "drafts");
  // Written out: questions are stored under it.
  assert.equal(
    item.id,
    "q-871e0aea7ba58bc848774d94b5db50515283c70659c57dffb0b0953253830761"
  );
  assert.equal(notices.length, 1);
  const changed = await run(
    "drafts",
    Effect.flip(call(ask, { ...request, title: "New" }))
  );
  assert.match(changed.message, /conflict/u);
  const another = await run("other", call(ask, request));
  assert.notEqual(another.id, item.id);
  const visible = await run(browser, call(list, { scope: "all" }));
  assert.equal(visible.items.length, 2);
});

test("two answers race, only the asker can claim the one saved result, once", async () => {
  const { run, events, mode } = world();
  const { id } = await run("drafts", call(ask, request));
  mode.after = barrier("inbox::state::get", "inbox.questions");
  const attempts = await Promise.all(
    ["First", "Last"].map(
      async (choice) =>
        await run(browser, Effect.result(call(answer, reply(id, choice))))
    )
  );
  assert.equal(attempts.filter(Result.isSuccess).length, 1);
  const result = await run("drafts", call(get, { id }));
  assert.equal(result.status, "answered");
  assert.deepEqual(attempts.find(Result.isSuccess)?.success, result);
  const visible = await run(browser, call(list, { scope: "all" }));
  assert.equal(visible.items.length, 0);
  const history = await run(
    browser,
    call(list, { scope: "all", includeClosed: true })
  );
  assert.deepEqual(history.items, [result]);
  const closed = await run(browser, Effect.flip(call(answer, reply(id))));
  assert.match(closed.message, /closed/u);
  const other = await run("other", Effect.flip(call(take, { id })));
  assert.match(other.message, /missing/u);
  const claims = await Promise.all(
    [1, 2].map(
      async () => await run("drafts", Effect.result(call(take, { id })))
    )
  );
  assert.equal(claims.filter(Result.isSuccess).length, 1);
  assert.deepEqual(claims.find(Result.isSuccess)?.success, result);
  assert.deepEqual(await run("drafts", call(ask, request)), result);
  assert.deepEqual(
    events,
    [raised, settled].map(({ id: functionId }) => ({
      dispatch: "remote",
      functionId,
      payload: { id, event_id: `${functionId}/${id}` },
    }))
  );
});

test("invalid replies and non-page callers leave the question open", async () => {
  const { run } = world();
  const { id } = await run("drafts", call(ask, request));
  await Promise.all(
    ["harness", "mcp-apps", "mcp-server", "drafts", "iii-cli:call", ""].map(
      async (worker) => {
        const refused = await run(worker, Effect.flip(call(answer, reply(id))));
        assert.match(refused.message, /refused|Denied/u);
      }
    )
  );
  await Promise.all(
    [
      [],
      [{ choices: ["Both"] }],
      [{ choices: ["First", "Last"] }],
      [{ choices: ["Last"], text: "First" }],
    ].map(async (replies) => {
      const invalid = await run(
        browser,
        Effect.flip(call(answer, { id, replies }))
      );
      assert.match(invalid.message, /invalid/u);
    })
  );
  const current = await run("drafts", call(get, { id }));
  assert.equal(current.status, "open");
});

test("deadlines close at the boundary without waiting for the next sweep", async () => {
  const { run, events } = world();
  await run(
    browser,
    Effect.gen(function* deadline() {
      const { id } = yield* call(ask, { ...request, expiresAt: 1000 });
      yield* TestClock.adjust("1 second");
      assert.equal((yield* call(list, { scope: "all" })).items.length, 0);
      assert.match(
        (yield* Effect.flip(call(answer, reply(id)))).message,
        /expired/u
      );
      assert.equal((yield* call(get, { id })).status, "expired");
      yield* call(ask, { ...request, requestId: "second", expiresAt: 2000 });
      yield* TestClock.adjust("1 second");
      yield* reconcile;
      yield* reconcile;
      assert.deepEqual(
        (yield* call(list, { scope: "all", includeClosed: true })).items.map(
          (item) => item.status
        ),
        ["expired", "expired"]
      );
    })
  );
  assert.equal(events.length, 4);
});

test("a missing destination recovers, an uncertain send never repeats, free text survives", async () => {
  const { run, notices, mode, events } = world();
  mode.missed = true;
  mode.nowhere = true;
  const { id } = await run(
    "drafts",
    call(ask, { title: "Why?", requestId: "why" })
  );
  assert.equal(events.length, 0);
  mode.missed = false;
  await run(browser, reconcile);
  assert.equal(events.length, 1);
  assert.equal(notices.length, 0);
  mode.nowhere = false;
  mode.lost = true;
  await run(browser, reconcile);
  await run(browser, reconcile);
  assert.equal(notices.length, 1);
  const text = (value: string) =>
    call(answer, { id, replies: [{ choices: [], text: value }] });
  const bad = await run(browser, Effect.flip(text("  ")));
  assert.match(bad.message, /invalid/u);
  await run(browser, text("Keep both"));
  const saved = await run("drafts", call(take, { id }));
  assert.equal(saved.replies?.[0]?.text, "Keep both");
});

test("a message refused for its pace is sent later, once", async () => {
  const { run, notices, mode } = world();
  mode.tooFast = true;
  await run("drafts", call(ask, request));
  await run(browser, reconcile);
  assert.equal(notices.length, 0);
  mode.tooFast = false;
  await run(browser, reconcile);
  await run(browser, reconcile);
  assert.equal(notices.length, 1);
});

const waiting = {
  id: "ny_a_1_s.c",
  kind: "approval",
  session_id: "s",
  root_session_id: "s",
  ref: { function_call_id: "c" },
  since_ms: 1,
  harness: "iii",
  summary: "A call waits",
} as const;

test("each notice keeps one id across retries, and the next question under a link has its own", async () => {
  const { run, deliveries, mode } = world([waiting]);
  mode.pending = true;
  await run(browser, reconcile);
  await run(browser, reconcile);
  mode.pending = false;
  await run(browser, reconcile);
  await run(browser, reconcile);
  assert.equal(deliveries.length, 3);
  assert.equal(new Set(deliveries.map((each) => each.deliveryId)).size, 1);
  // The call was allowed and now asks for a folder: the same link, another question.
  mode.askedAt = 2000;
  await run(browser, reconcile);
  assert.equal(deliveries.length, 4);
  assert.equal(deliveries[3]?.link, deliveries[0]?.link);
  assert.notEqual(deliveries[3]?.deliveryId, deliveries[0]?.deliveryId);
});

test("a link notify does not pass on is left out, and the person is told once", async () => {
  const { run, deliveries, notices, mode } = world([waiting]);
  mode.linkRefused = true;
  await run(browser, reconcile);
  await run(browser, reconcile);
  assert.deepEqual(notices, ["Approval requested"]);
  assert.equal(deliveries.length, 2);
  assert.equal(deliveries[1]?.link, undefined);
  assert.notEqual(deliveries[1]?.deliveryId, deliveries[0]?.deliveryId);
});

test("questions turned off send no message, a held call still does", async () => {
  const { run, notices, mode, events } = world([waiting]);
  mode.questionMessages = false;
  await run("drafts", call(ask, request));
  await run(browser, reconcile);
  // The question itself is raised as always; the one message is about the call.
  assert.equal(events.length, 1);
  assert.equal(notices.length, 1);
  mode.questionMessages = true;
  await run(browser, reconcile);
  await run(browser, reconcile);
  assert.equal(notices.length, 2);
});

test("a held call is told of beside a kind Inbox does not know and a row it cannot read", async () => {
  const held = {
    id: "ny_a_1_s.c",
    kind: "approval",
    session_id: "s",
    root_session_id: "s",
    ref: { function_call_id: "c" },
    since_ms: 1,
    harness: "iii",
    summary: "A call waits",
  };
  const { run, notices, logged } = world([
    {
      ...held,
      id: "ny_q_1_s.m",
      kind: "message",
      ref: { question_id: "m" },
      summary: "Message from another conversation",
    },
    { ...held, id: "ny_a_1_s.d", since_ms: "private words" },
    held,
  ]);
  await run("harness", reconcile);
  assert.equal(notices.length, 2);
  const { items, stockAvailable } = await run(
    browser,
    call(list, { scope: "all" })
  );
  assert.deepEqual(
    items.map((item) => item.id),
    ["ny_q_1_s.m", "ny_a_1_s.c"]
  );
  assert.equal(stockAvailable, false);
  const events = JSON.stringify(logged);
  assert.match(events, /"unreadable":1/u);
  assert.ok(!events.includes("private words"));
});

test("until the stored choice has been read, a question sends no message", async () => {
  const { run, notices, mode } = world();
  mode.settingsUnread = true;
  await run("drafts", call(ask, request));
  assert.equal(notices.length, 0);
  mode.settingsUnread = false;
  await run(browser, reconcile);
  assert.equal(notices.length, 1);
});

test("a harness change prompts one notification without copying a session into automation history", async () => {
  const { run, events, notices } = world([
    {
      id: "ny_q_1_s.t",
      kind: "trust",
      session_id: "s",
      root_session_id: "s",
      ref: { question_id: "t" },
      since_ms: 1,
      harness: "iii",
      summary: "Open the conversation",
    },
  ]);
  await run("harness", call(refresh, {}));
  assert.equal(notices.length, 0);
  await Promise.all([run("harness", reconcile), run("harness", reconcile)]);
  assert.equal(notices.length, 1);
  assert.equal(events.length, 0);
  const result = await run(
    browser,
    call(list, { scope: "all", includeClosed: true })
  );
  assert.deepEqual(
    result.items.map((item) => item.kind),
    ["external"]
  );
  const failed = await run(
    browser,
    Effect.flip(call(answer, reply("ny_q_1_s.t")))
  );
  assert.match(failed.message, /invalid/u);
});
