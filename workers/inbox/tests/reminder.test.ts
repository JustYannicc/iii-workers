import assert from "node:assert/strict";

import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { call } from "iii-effect";
import { heldCallDeliveryIds } from "notify/inbox-ids";
import { test } from "vitest";

import { ask } from "../src/contracts.ts";
import { noticeKey } from "../src/delivery.ts";
import type { AskEntry, NeedYouItem } from "../src/stock-contracts.ts";
import { mark } from "../src/store.ts";
import { barrier, browser, reconcile, request, world } from "./world.ts";

/** As the harness lists a held call: `since_ms` is the gate's `pending_at`. */
const waiting = {
  id: "ny_a_1_s.c",
  kind: "approval",
  session_id: "s",
  root_session_id: "s",
  ref: { function_call_id: "c" },
  since_ms: 1000,
  harness: "iii",
  summary: "A call waits",
} as const;
const REMINDER = "Reminder: approval requested";

/** Sweeps once now and once after each of these waits. */
const sweeps = (...waits: readonly `${number} minutes`[]) =>
  Effect.gen(function* sweep() {
    yield* reconcile;
    for (const wait of waits) {
      yield* TestClock.adjust(wait);
      yield* reconcile;
    }
  });

test("a held call whose message is unconfirmed gets one marked reminder after five minutes", async () => {
  const { run, deliveries, mode } = world([waiting]);
  mode.unknown = true;
  await run(
    browser,
    Effect.gen(function* story() {
      yield* sweeps("4 minutes");
      assert.equal(deliveries.length, 1);
      mode.unknown = false;
      yield* sweeps("1 minutes", "5 minutes", "30 minutes");
    })
  );
  assert.equal(deliveries.length, 2);
  const [first, reminder] = deliveries;
  assert.deepEqual(reminder, {
    body: "This is a repeat. Open Inbox in the console to review what is waiting.",
    deliveryId: reminder?.deliveryId,
    title: REMINDER,
  });
  assert.match(reminder?.deliveryId ?? "", /^[0-9a-f]{64}$/u);
  assert.notEqual(reminder?.deliveryId, first?.deliveryId);
  // Whoever looks up whether Inbox told of this call finds both.
  const ids = heldCallDeliveryIds({ askedAt: 1000, id: waiting.id });
  for (const each of deliveries) {
    assert.ok(ids.includes(each.deliveryId ?? ""));
  }
});

test("an unconfirmed reminder is not repeated, and one that was not sent keeps its id", async () => {
  const uncertain = world([waiting]);
  uncertain.mode.unknown = true;
  await uncertain.run(browser, sweeps("5 minutes", "5 minutes", "30 minutes"));
  assert.equal(uncertain.deliveries.length, 2);

  const later = world([waiting]);
  later.mode.unknown = true;
  await later.run(
    browser,
    Effect.gen(function* story() {
      yield* reconcile;
      later.mode.unknown = false;
      later.mode.pending = true;
      yield* sweeps("5 minutes", "1 minutes");
      later.mode.pending = false;
      yield* sweeps("1 minutes", "5 minutes");
    })
  );
  const [, ...reminders] = later.deliveries;
  assert.deepEqual(later.notices, [REMINDER]);
  assert.ok(reminders.length > 1);
  assert.equal(new Set(reminders.map((each) => each.deliveryId)).size, 1);
});

test("a call settled before the reminder, even during the sweep, gets none", async () => {
  const { run, deliveries, mode } = world([waiting]);
  mode.unknown = true;
  await run(
    browser,
    Effect.gen(function* story() {
      yield* reconcile;
      mode.unknown = false;
      yield* TestClock.adjust("5 minutes");
      // The sweep still finds the call; it is settled before the reminder would go.
      mode.afterHeld = () =>
        Effect.sync(() => {
          mode.settled = true;
        });
      yield* reconcile;
      yield* reconcile;
    })
  );
  assert.equal(deliveries.length, 1);
});

test("a call asked again under the same id during the sweep gets a message of its own, no reminder", async () => {
  const { run, deliveries, mode, notices } = world([waiting]);
  mode.unknown = true;
  await run(
    browser,
    Effect.gen(function* story() {
      yield* reconcile;
      mode.unknown = false;
      yield* TestClock.adjust("5 minutes");
      mode.afterHeld = () =>
        Effect.sync(() => {
          mode.askedAt = 2000;
        });
      yield* reconcile;
      yield* reconcile;
    })
  );
  assert.deepEqual(notices, ["An agent asks for your approval"]);
  assert.equal(deliveries.length, 2);
});

test("a confirmed message and a question get no reminder", async () => {
  const confirmed = world([waiting]);
  await confirmed.run(browser, sweeps("5 minutes", "30 minutes"));
  assert.equal(confirmed.deliveries.length, 1);

  const question = world();
  question.mode.unknown = true;
  await question.run(
    "drafts",
    Effect.gen(function* story() {
      yield* call(ask, request);
      yield* sweeps("5 minutes", "30 minutes");
    })
  );
  assert.equal(question.deliveries.length, 1);
});

test("a message a restart may have lost gets the one reminder, when the call still waits", async () => {
  const { run, deliveries, mode, notices } = world([waiting]);
  await run(
    browser,
    Effect.gen(function* story() {
      yield* sweeps("30 minutes");
      assert.equal(deliveries.length, 1);
      mode.lostIds.add(deliveries[0]?.deliveryId ?? "");
      mode.outboxDown = true;
      yield* sweeps("1 minutes");
      assert.equal(deliveries.length, 1);
      mode.outboxDown = false;
      yield* sweeps("1 minutes");
      // The next restart may have lost the reminder too: there is no second one.
      mode.lostIds.add(deliveries[1]?.deliveryId ?? "");
      yield* sweeps("5 minutes", "30 minutes");
    })
  );
  assert.deepEqual(notices, ["An agent asks for your approval", REMINDER]);
  assert.notEqual(deliveries[1]?.deliveryId, deliveries[0]?.deliveryId);
});

test("a message sent without its refused link is found under the id it went out with", async () => {
  const { run, deliveries, mode, notices } = world([waiting]);
  mode.linkRefused = true;
  await run(
    browser,
    Effect.gen(function* story() {
      yield* sweeps("5 minutes");
      mode.lostIds.add(deliveries[1]?.deliveryId ?? "");
      yield* sweeps("1 minutes");
    })
  );
  assert.deepEqual(notices, ["Approval requested", REMINDER]);
});

test("a restart gives no reminder for a settled call, nor a second one after an unconfirmed send", async () => {
  const settled = world([waiting]);
  await settled.run(
    browser,
    Effect.gen(function* story() {
      yield* sweeps("5 minutes");
      settled.mode.lostIds.add(settled.deliveries[0]?.deliveryId ?? "");
      settled.mode.afterHeld = () =>
        Effect.sync(() => {
          settled.mode.settled = true;
        });
      yield* sweeps("1 minutes");
    })
  );
  assert.equal(settled.deliveries.length, 1);

  const reminded = world([waiting]);
  reminded.mode.unknown = true;
  await reminded.run(
    browser,
    Effect.gen(function* story() {
      yield* reconcile;
      reminded.mode.unknown = false;
      yield* sweeps("5 minutes");
      for (const { deliveryId } of reminded.deliveries) {
        reminded.mode.lostIds.add(deliveryId ?? "");
      }
      yield* sweeps("5 minutes", "30 minutes");
    })
  );
  assert.equal(reminded.deliveries.length, 2);
});

test("an id notify does not know is no reason for a reminder", async () => {
  const { run, deliveries } = world([waiting]);
  await run(
    browser,
    Effect.gen(function* story() {
      yield* reconcile;
      const first = deliveries.splice(0);
      assert.equal(first.length, 1);
      yield* sweeps("5 minutes", "30 minutes");
    })
  );
  assert.equal(deliveries.length, 0);
});

test("the wait is the stored one and starts with the send, and unread settings send no reminder", async () => {
  const { run, deliveries, mode } = world([waiting]);
  mode.unknown = true;
  mode.reminderMinutes = 30;
  await run(
    browser,
    Effect.gen(function* story() {
      // The call has waited for an hour when the first message goes out.
      yield* TestClock.adjust("60 minutes");
      yield* sweeps("29 minutes");
      assert.equal(deliveries.length, 1);
      yield* sweeps("1 minutes");
      assert.equal(deliveries.length, 2);
    })
  );

  const unread = world([waiting]);
  unread.mode.unknown = true;
  unread.mode.settingsUnread = true;
  await unread.run(browser, sweeps("6 minutes", "60 minutes"));
  assert.equal(unread.deliveries.length, 1);
  await unread.run("drafts", call(ask, request));
  assert.equal(unread.deliveries.length, 1);
});

test("a receipt from before the time was kept is due from when the call was asked, once", async () => {
  const { run, deliveries } = world([waiting]);
  await run(
    browser,
    Effect.gen(function* story() {
      const key = noticeKey({
        asker: "",
        body: "",
        id: waiting.id,
        kind: "approval",
        prompts: [],
        raisedAt: 1000,
        status: "open",
        title: "",
      });
      yield* mark({ key, status: "unknown" });
      yield* sweeps("5 minutes");
      assert.equal(deliveries.length, 0);
      yield* sweeps("1 minutes", "5 minutes");
    })
  );
  assert.deepEqual(
    deliveries.map((each) => each.title),
    [REMINDER]
  );
});

test("two sweeps at once send one message and one reminder", async () => {
  const { run, deliveries, mode } = world([waiting]);
  const both = Effect.all([reconcile, reconcile], { concurrency: 2 });
  mode.unknown = true;
  await run(
    browser,
    Effect.gen(function* story() {
      mode.after = barrier("inbox::state::list", "inbox.delivery");
      yield* both;
      assert.equal(deliveries.length, 1);
      yield* TestClock.adjust("5 minutes");
      mode.after = barrier("inbox::state::list", "inbox.delivery");
      yield* both;
    })
  );
  assert.equal(deliveries.length, 2);
});

test("the gate must name exactly this call, undecided, right before the reminder", async () => {
  const others = [
    { approved: true },
    { session_id: "other" },
    { function_call_id: "other" },
  ];
  await Promise.all(
    others.map(async (held) => {
      const { run, deliveries, mode } = world([waiting]);
      mode.unknown = true;
      await run(
        browser,
        Effect.gen(function* story() {
          yield* reconcile;
          yield* TestClock.adjust("5 minutes");
          // The sweep still reads the call as it was; the answer right before differs.
          mode.afterHeld = () =>
            Effect.sync(() => {
              mode.held = held;
            });
          yield* reconcile;
        })
      );
      assert.equal(deliveries.length, 1, JSON.stringify(held));
    })
  );
});

test("a gate that cannot be read sends no reminder and no second message about the call", async () => {
  const { run, deliveries, mode } = world([waiting]);
  mode.unknown = true;
  await run(
    browser,
    Effect.gen(function* story() {
      yield* reconcile;
      yield* TestClock.adjust("5 minutes");
      mode.afterHeld = () =>
        Effect.sync(() => {
          mode.gateDown = true;
        });
      yield* reconcile;
      yield* reconcile;
      assert.equal(deliveries.length, 1);
      mode.afterHeld = () => Effect.void;
      mode.gateDown = false;
      yield* reconcile;
    })
  );
  assert.deepEqual(
    deliveries.map((each) => each.title),
    ["An agent asks for your approval", REMINDER]
  );
});

test("a call the gate cannot be asked about is told all the same, then with its link", async () => {
  const { run, mode, notices } = world([waiting]);
  mode.gateDown = true;
  mode.questionMessages = false;
  await run(browser, sweeps("1 minutes", "30 minutes"));
  assert.deepEqual(notices, ["Approval requested"]);
  mode.gateDown = false;
  await run(browser, sweeps("1 minutes", "30 minutes"));
  assert.deepEqual(notices, [
    "Approval requested",
    "An agent asks for your approval",
  ]);
});

test("a general message still waiting to go out is dropped once the call itself is told", async () => {
  const { run, mode, notices } = world([waiting]);
  mode.gateDown = true;
  mode.nowhere = true;
  await run(browser, reconcile);
  mode.gateDown = false;
  mode.nowhere = false;
  await run(browser, reconcile);
  mode.gateDown = true;
  await run(browser, sweeps("1 minutes"));
  assert.deepEqual(notices, ["An agent asks for your approval"]);
});

test("a refused message goes out while the gate cannot be read", async () => {
  const { run, mode, notices } = world([waiting]);
  mode.nowhere = true;
  await run(browser, reconcile);
  assert.deepEqual(notices, []);
  mode.nowhere = false;
  mode.gateDown = true;
  await run(browser, sweeps("1 minutes", "1 minutes"));
  assert.deepEqual(notices, ["Approval requested"]);
});

test("a call told while another sweep waited for the gate does not ring again", async () => {
  const { run, mode, notices } = world([waiting]);
  mode.gateDown = true;
  mode.beforeGateFails = () =>
    Effect.promise(async () => {
      mode.beforeGateFails = () => Effect.void;
      mode.gateDown = false;
      await run(browser, reconcile);
      mode.gateDown = true;
    });
  await run(browser, sweeps("1 minutes", "30 minutes"));
  assert.deepEqual(notices, ["An agent asks for your approval"]);
});

test("a held call notify may have sent gets its reminder, not a message under another id", async () => {
  const { run, mode, notices } = world([waiting]);
  mode.outboxDown = true;
  await run(browser, reconcile);
  mode.outboxDown = false;
  mode.gateDown = true;
  await run(browser, sweeps("1 minutes", "30 minutes"));
  assert.deepEqual(notices, []);
  mode.gateDown = false;
  await run(browser, sweeps("5 minutes", "30 minutes"));
  assert.deepEqual(notices, [REMINDER]);
});

test("a reminder notify could not take is sent once it can", async () => {
  const { run, mode, notices } = world([waiting]);
  mode.outboxDown = true;
  await run(browser, reconcile);
  await run(
    browser,
    Effect.gen(function* story() {
      // The clock starts anew here, at the time of the first message.
      yield* TestClock.adjust("5 minutes");
      // The first message can't be confirmed, so the reminder is due, and refused as well.
      yield* sweeps("2 minutes");
      assert.deepEqual(notices, []);
      mode.outboxDown = false;
      yield* sweeps("1 minutes", "30 minutes");
    })
  );
  assert.deepEqual(notices, [REMINDER]);
});

test("a question is told once notify can read its records again", async () => {
  const { run, mode, notices } = world();
  mode.outboxDown = true;
  await run("drafts", call(ask, request));
  assert.deepEqual(notices, []);
  mode.outboxDown = false;
  await run(browser, sweeps("1 minutes"));
  assert.deepEqual(notices, ["Your Inbox needs you"]);
});

test("a call an earlier version told of does not ring again while the gate cannot be read", async () => {
  const { run, mode, notices } = world([waiting]);
  const key = noticeKey({
    asker: "",
    body: "",
    functionCallId: "c",
    id: waiting.id,
    kind: "approval",
    prompts: [],
    raisedAt: mode.askedAt,
    status: "open",
    title: "",
  });
  await run(browser, mark({ key, status: "sent" }));
  mode.gateDown = true;
  await run(browser, sweeps("1 minutes", "30 minutes"));
  assert.deepEqual(notices, []);
  mode.gateDown = false;
  await run(browser, sweeps("1 minutes", "30 minutes"));
  assert.deepEqual(notices, []);
});

test("a second request under the same call is told while the gate cannot be read, once", async () => {
  const index: NeedYouItem[] = [waiting];
  const { run, mode, notices } = world(index);
  await run(browser, reconcile);
  assert.deepEqual(notices, ["An agent asks for your approval"]);
  // The call was allowed and now asks for a folder, and nothing of it can be read.
  index.splice(0, 1, { ...waiting, since_ms: 2000 });
  mode.askedAt = 2000;
  mode.gateDown = true;
  await run(browser, sweeps("1 minutes", "30 minutes"));
  assert.deepEqual(notices, [
    "An agent asks for your approval",
    "Approval requested",
  ]);
});

test("an agent's question that was told and then expires gets no second message", async () => {
  const { asks, run, notices } = world([
    {
      ...waiting,
      id: "ny_q_1_s.q",
      kind: "question",
      ref: { question_id: "q" },
    },
  ]);
  const asked: AskEntry = {
    about: { class: "routine" },
    asked_at: 1000,
    question_id: "q",
    questions: [
      {
        header: "Draft",
        multi_select: false,
        options: [{ label: "First" }],
        question: "Which?",
      },
    ],
    session_id: "s",
    state: "open",
  };
  asks.push(asked);
  await run(browser, reconcile);
  assert.deepEqual(notices, ["Your Inbox needs you"]);
  asks.splice(0, 1, { ...asked, state: "expired" });
  await run(browser, sweeps("1 minutes", "30 minutes"));
  assert.equal(notices.length, 1);
});
