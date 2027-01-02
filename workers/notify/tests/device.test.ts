import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import { TestClock } from "effect/testing";
import { testLayer } from "iii-effect";
import { memoryState } from "iii-effect/state";
import { test } from "vitest";

import { decisionOrigin, noticeFor, prepare } from "../src/ntfy.ts";
import type { publish } from "../src/ntfy.ts";
import { drain, enqueue, report } from "../src/outbox.ts";
import { dismiss } from "../src/receipts.ts";

const origin = "https://decisions.example.org:8443";
const link = `${origin}/decide/${"a".repeat(32)}`;
const approval = {
  title: "An agent asks for your approval",
  body: "Open the link to see it and allow or deny it.",
  link,
};
const message = { title: "Storage", body: "Storage is low", deliveryId: "one" };

test("device configuration accepts the same trimmed HTTPS origin as Inbox", () => {
  assert.equal(decisionOrigin(`  ${origin}/ `), origin);
  assert.equal(prepare("inbox", approval, ` ${origin}/ `)?.click, link);
  for (const bad of [
    "",
    "http://example.org",
    link,
    `${origin}//`,
    `${origin}/?q=1`,
  ]) {
    assert.equal(decisionOrigin(bad), undefined);
    assert.equal(prepare("inbox", approval, bad), undefined);
  }
});

test("only the decision notice may open a page", () => {
  assert.deepEqual(prepare("inbox", approval, origin), {
    title: "An agent is waiting for your answer",
    message: approval.body,
    priority: 5,
    click: link,
  });
  assert.equal(
    prepare(
      "disk-warning",
      { ...message, title: "An agent is waiting for your answer" },
      origin
    ),
    undefined
  );
  const credentialled = new URL(link);
  credentialled.username = "someone";
  for (const bad of [
    `${link}?`,
    `${link}#x`,
    `${link}/`,
    link.replace("aaaa", "AAAA"),
    link.replace("decide", "a/../decide"),
    credentialled.href,
    link.replace(":8443", ""),
  ]) {
    assert.equal(
      prepare("inbox", { ...approval, link: bad }, origin),
      undefined
    );
  }
  assert.equal(
    prepare("inbox", { ...approval, actions: [] }, origin),
    undefined
  );
  assert.equal(
    prepare("inbox", { ...approval, body: "Different" }, origin),
    undefined
  );
  assert.equal(prepare("disk-warning", approval, origin), undefined);
  // An agent's own call comes from the harness.
  for (const other of ["unknown", "harness", "automation"]) {
    assert.equal(prepare(other, message, origin), undefined);
  }
  for (const producer of [
    "gateway",
    "connect",
    "google-cloud",
    "gmail",
    "capture",
  ]) {
    assert.deepEqual(prepare(producer, message, origin), {
      title: message.title,
      message: message.body,
      priority: 3,
    });
    assert.equal(prepare(producer, approval, origin), undefined);
    assert.equal(
      prepare(producer, { ...message, title: approval.title }, origin),
      undefined
    );
  }
  assert.equal(
    prepare(
      "inbox",
      {
        title: "Approval requested",
        body: "Open Inbox in the console to review what is waiting.",
      },
      origin
    )?.priority,
    5
  );
  assert.equal(prepare("disk-warning", message, origin)?.priority, 2);
  assert.equal(prepare("cloakbrowser", message, origin)?.priority, 3);
  assert.equal(prepare("cloakbrowser-copy", message, origin), undefined);
  assert.equal(
    prepare("disk-warning", { ...message, urgency: "urgent" }, origin)
      ?.priority,
    4
  );
});

const decoded = Schema.decodeUnknownSync(
  Schema.Struct({ swapped: Schema.Boolean })
);
const world = (durable: boolean) => {
  const state = memoryState();
  return testLayer({
    name: "notify",
    state: (id, input) => {
      const answer = state(id.replace(/^notify::state::/u, "state::"), input);
      if (id === "notify::state::compare-and-set" && answer) {
        return { value: { ...decoded(answer.value), durable } };
      }
      return answer;
    },
  });
};
test("a missing durable acknowledgement prevents dispatch", async () => {
  let calls = 0;
  await Effect.runPromise(
    Effect.gen(function* run() {
      const result = yield* enqueue("disk-warning", message, () => {
        calls += 1;
        return Effect.succeed({ kind: "unknown" });
      }).pipe(Effect.flip);
      assert.equal(result._tag, "OutboxUnavailable");
      assert.equal(calls, 0);
      assert.equal((yield* report).storageFailure, true);
      yield* drain();
      assert.equal((yield* report).storageFailure, false);
    }).pipe(Effect.provide(world(false)))
  );
});
test("neither cron nor a duplicate producer retries an uncertain attempt", async () => {
  let calls = 0;
  const send = () => {
    calls += 1;
    return Effect.succeed({ kind: "unknown" as const });
  };
  await Effect.runPromise(
    Effect.gen(function* run() {
      for (let i = 0; i < 2; i += 1) {
        const failure = yield* enqueue(
          "certificate-renewal",
          message,
          send
        ).pipe(Effect.flip);
        assert.equal(failure._tag, "DeliveryUnknown");
        yield* drain(send);
      }
      assert.equal(calls, 1);
      const status = yield* report;
      assert.equal(status.unknown, 1);
      assert.doesNotMatch(JSON.stringify(status), /Storage/u);
    }).pipe(Effect.provide(world(true)))
  );
});

test("only Inbox may send the separate plain reminder", () => {
  const note = {
    title: "Reminder: approval requested",
    body: "This is a repeat. Open Inbox in the console to review what is waiting.",
  };
  assert.deepEqual(prepare("inbox", note, origin), {
    title: note.title,
    message: note.body,
    priority: 5,
  });
  assert.equal(prepare("inbox", { ...note, link }, origin), undefined);
  assert.equal(prepare("inbox", { ...note, body: "Other" }, origin), undefined);
  assert.equal(prepare("luma", note, origin), undefined);
});
test("two notices can share an approval link but a replay uses the same receipt", async () => {
  const old = process.env.INBOX_DECIDE_URL;
  process.env.INBOX_DECIDE_URL = origin;
  let sent = 0;
  const send = () => {
    sent += 1;
    return Effect.succeed({
      kind: "accepted" as const,
      receipt: String(sent).padStart(12, "0"),
    });
  };
  try {
    await Effect.runPromise(
      Effect.gen(function* run() {
        const absent = yield* enqueue("inbox", approval, send).pipe(
          Effect.flip
        );
        assert.equal(absent._tag, "NotificationIdRequired");
        const one = yield* enqueue(
          "inbox",
          { ...approval, deliveryId: "one" },
          send
        );
        assert.deepEqual(
          yield* enqueue("inbox", { ...approval, deliveryId: "one" }, send),
          one
        );
        const two = yield* enqueue(
          "inbox",
          { ...approval, deliveryId: "two" },
          send
        );
        assert.notEqual(one.message, two.message);
        assert.equal(sent, 2);
      }).pipe(Effect.provide(world(true)))
    );
  } finally {
    if (old === undefined) {
      delete process.env.INBOX_DECIDE_URL;
    } else {
      process.env.INBOX_DECIDE_URL = old;
    }
  }
});

const console_ = "https://console.example.org";

test("Inbox's messages about what waits in a chat open that chat, and nothing else of the console", () => {
  const waits = "It waits for your answer in iii.";
  const chat = {
    body: waits,
    link: `${console_}/#/chat/main%201`,
    title: "A chat needs you",
  };
  assert.deepEqual(prepare("inbox", chat, origin, console_), {
    click: chat.link,
    message: waits,
    priority: 4,
    title: chat.title,
  });
  const start = {
    body: "This is a repeat. It still waits for you in iii.",
    link: `${console_}/`,
    title: "Your Inbox needs you",
  };
  assert.equal(
    prepare("inbox", start, origin, console_)?.click,
    `${console_}/`
  );
  for (const bad of [
    { ...chat, link: `${console_}/#/settings` },
    { ...chat, link: `${console_}/#/chat/` },
    { ...chat, link: `${console_}/#/chat/a/b` },
    { ...chat, link: `${console_}/#/chat/a?b=c` },
    { ...chat, link: "https://elsewhere.example.org/#/chat/a" },
    { ...chat, body: "Approve it now" },
    { ...chat, title: "Your Inbox needs you" },
    { ...start, link: `${console_}/other` },
  ]) {
    assert.equal(prepare("inbox", bad, origin, console_), undefined);
  }
  assert.equal(prepare("inbox", chat, origin), undefined);
  assert.equal(
    prepare("inbox", chat, origin, "http://console.example.org"),
    undefined
  );
  // Another worker's link never opens from the device.
  assert.equal(
    prepare("gitlab-watch", chat, origin, console_)?.click,
    undefined
  );
});

test("a device does not say which website a login is for", () => {
  const notice = {
    body: "It uses the login for shop.example.org.",
    deliveryId: "one",
    title: "iii is signing in at shop.example.org",
    urgency: "urgent" as const,
  };
  assert.deepEqual(prepare("onepassword", notice, origin), {
    message: "Look in iii's Inbox, soon if you didn't expect anything.",
    priority: 4,
    title: "1Password has something for you",
  });
  assert.equal(
    noticeFor("onepassword", notice).title,
    "iii is signing in at shop.example.org"
  );
});

test("only Inbox tells of a second device that can decide, in its own words", () => {
  const added = {
    ...message,
    body: "If this wasn't you, remove it on the computer that manages this installation.",
    title: "A second device can decide in Inbox",
  };
  assert.equal(prepare("inbox", added, origin)?.priority, 4);
  assert.equal(
    prepare("inbox", { ...added, body: "Nothing to do." }, origin),
    undefined
  );
  assert.equal(
    prepare("apps", added, origin)?.title,
    `Automation: ${added.title}`
  );
  assert.equal(prepare("luma", added, origin), undefined);
});

test("refusals retry until expiry, stale alerts disappear and tombstones survive", async () => {
  const plain = {
    ...message,
    title: "Your Inbox needs you",
    body: "Open Inbox in the console to review what is waiting.",
  };
  assert.equal(prepare("inbox", plain, origin)?.priority, 4);
  let calls = 0;
  const refuse = () => {
    calls += 1;
    return Effect.succeed({ kind: "refused" as const });
  };
  await Effect.runPromise(
    Effect.gen(function* run() {
      yield* enqueue("inbox", plain, refuse).pipe(Effect.flip);
      yield* enqueue("disk-warning", message, refuse).pipe(Effect.flip);
      yield* enqueue("luma", message, () =>
        Effect.succeed({ kind: "unknown" })
      ).pipe(Effect.flip);
      assert.equal((yield* report).pending, 2);
      yield* TestClock.adjust("6 seconds");
      yield* drain(refuse);
      assert.equal(calls, 3);
      yield* TestClock.adjust("25 hours");
      yield* drain(refuse);
      assert.equal((yield* report).expired, 1);
      assert.equal((yield* report).pending, 0);
      yield* TestClock.adjust("25 hours");
      const status = yield* report;
      assert.equal(status.expired + status.unknown + status.pending, 0);
      assert.equal(
        (yield* enqueue("disk-warning", message, refuse).pipe(Effect.flip))
          ._tag,
        "DeliveryExpired"
      );
      assert.equal(
        (yield* enqueue("luma", message, refuse).pipe(Effect.flip))._tag,
        "DeliveryUnknown"
      );
      assert.equal(calls, 3);
    }).pipe(
      Effect.provide(world(true).pipe(Layer.provideMerge(TestClock.layer())))
    )
  );
});

test("only Inbox may dismiss its own notice and an old send cannot revive it", async () => {
  const note = {
    ...message,
    title: "Approval requested",
    body: "Open Inbox in the console to review what is waiting.",
  };
  const requests: unknown[] = [];
  const send = (_path: string, notice: Parameters<typeof publish>[1]) => {
    requests.push(notice);
    return Effect.succeed({
      kind: "accepted" as const,
      receipt: "abcdefghijkl",
    });
  };
  await Effect.runPromise(
    Effect.gen(function* run() {
      yield* enqueue("inbox", note, send);
      assert.equal(
        (yield* dismiss("disk-warning", "one", send)).status,
        "unknown_id"
      );
      assert.equal((yield* dismiss("inbox", "two", send)).status, "unknown_id");
      assert.equal((yield* dismiss("inbox", "one", send)).status, "withdrawn");
      assert.equal((yield* dismiss("inbox", "one", send)).status, "withdrawn");
      yield* enqueue("inbox", note, send).pipe(Effect.flip);
      assert.deepEqual(requests.slice(1), [{ withdraw: "abcdefghijkl" }]);
      const other = { ...note, deliveryId: "pending" };
      yield* enqueue("inbox", other, () =>
        Effect.succeed({ kind: "refused" })
      ).pipe(Effect.flip);
      assert.equal(
        (yield* dismiss("inbox", "pending", send)).status,
        "withdrawn"
      );
      assert.equal((yield* report).pending, 0);
      assert.equal(requests.length, 2);
    }).pipe(Effect.provide(world(true)))
  );
});

test("a definite refusal retries successfully once", async () => {
  let attempts = 0;
  const send: typeof publish = () => {
    attempts += 1;
    return attempts === 1
      ? Effect.succeed({ kind: "refused" })
      : Effect.succeed({ kind: "accepted", receipt: "abcdefghijkl" });
  };
  await Effect.runPromise(
    Effect.gen(function* retry() {
      yield* enqueue("disk-warning", message, send).pipe(Effect.flip);
      yield* TestClock.adjust("6 seconds");
      yield* drain(send);
      yield* drain(send);
      assert.equal((yield* report).pending, 0);
      assert.equal(
        (yield* enqueue("disk-warning", message, send)).message,
        "abcdefghijkl"
      );
      assert.equal(attempts, 2);
    }).pipe(
      Effect.provide(world(true).pipe(Layer.provideMerge(TestClock.layer())))
    )
  );
});
