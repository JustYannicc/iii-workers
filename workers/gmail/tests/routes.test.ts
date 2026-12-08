// What a person does in Gmail that the API offers only in pieces, or not at all: tabs, spam and
// importance as labels; snooze on the workflow engine; blocking by a filter; unsubscribing by
// List-Unsubscribe; and the refusals that name what is missing.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Predicate } from "effect";
import { call, waitFor } from "iii-effect";

import {
  blockSender,
  cancelSnoozed,
  createSnoozed,
  listBlocked,
  listSnoozed,
  ConflictingChanges,
  modifyMessages,
  muteThread,
  NotOffered,
  emptyTrash,
  unblockSender,
  unsubscribe,
} from "../src/contracts.ts";
import { gmail, ok, refused } from "./harness.ts";

const ME = "/gmail/v1/users/me";

/** A value inside what a request carried, read without trusting its shape. */
const at = (value: unknown, ...keys: string[]): unknown => {
  let inner = value;
  for (const key of keys) {
    inner = Predicate.hasProperty(inner, key) ? inner[key] : undefined;
  }
  return inner;
};

await test("spam, importance and an inbox tab are label changes", async () => {
  const { run, sent } = gmail(() => ({ body: null, status: 204 }));
  await run(
    call(modifyMessages, {
      category: "promotions",
      ids: ["m1"],
      important: true,
      spam: false,
    })
  );
  assert.deepEqual(sent[0]?.body, {
    addLabelIds: ["IMPORTANT", "CATEGORY_PROMOTIONS", "INBOX"],
    ids: ["m1"],
    removeLabelIds: [
      "CATEGORY_FORUMS",
      "CATEGORY_PERSONAL",
      "CATEGORY_SOCIAL",
      "CATEGORY_UPDATES",
      "SPAM",
    ],
  });
  await run(call(modifyMessages, { ids: ["m1"], spam: true }));
  assert.deepEqual(sent[1]?.body, {
    addLabelIds: ["SPAM"],
    ids: ["m1"],
    removeLabelIds: ["INBOX"],
  });
});

await test("changes that would add and remove the same label are refused before Gmail is asked", async () => {
  const { run, sent } = gmail(() => ({ body: null, status: 204 }));
  const result = await run(
    call(modifyMessages, { archive: true, ids: ["m1"], spam: false })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ConflictingChanges
  );
  assert.deepEqual(result.failure.label_ids, ["INBOX"]);
  assert.deepEqual(sent, []);
});

await test("a snooze archives now and brings the conversation back, unread, at its time", async () => {
  const harness = gmail(() => ok({ id: "t1" }));
  const { dispose, run } = harness.runtime();
  const until = new Date(Date.now() + 300).toISOString();
  const created = await run(
    call(createSnoozed, { account: "work", thread_id: "t1", until })
  );
  assert.ok(created._tag === "Success");
  assert.deepEqual(harness.sent[0]?.body, {
    addLabelIds: [],
    removeLabelIds: ["INBOX"],
  });
  await Effect.runPromise(
    waitFor(
      "the snooze to end",
      Effect.promise(
        async () => await run(call(listSnoozed, { all: true }))
      ).pipe(
        Effect.map(
          (result) =>
            result._tag === "Success" &&
            result.success.snoozed.some((each) => each.status === "back")
        )
      )
    )
  );
  assert.deepEqual(harness.sent.at(-1)?.body, {
    addLabelIds: ["INBOX", "UNREAD"],
    removeLabelIds: [],
  });
  assert.equal(harness.sent.at(-1)?.path, `${ME}/threads/t1/modify`);
  await dispose();
});

await test("a snooze Gmail refuses leaves no row; one whose answer was lost stays, failed, to be put back", async () => {
  let answer = refused(404, "Requested entity was not found.");
  const harness = gmail(() => answer);
  const { dispose, run } = harness.runtime();
  const until = new Date(Date.now() + 3_600_000).toISOString();
  const gone = await run(
    call(createSnoozed, { account: "work", thread_id: "t1", until })
  );
  assert.ok(gone._tag === "Failure");
  const none = await run(call(listSnoozed, { all: true }));
  assert.ok(none._tag === "Success");
  assert.deepEqual(none.success.snoozed, []);
  answer = refused(503, "Backend Error");
  const lost = await run(
    call(createSnoozed, { account: "work", thread_id: "t1", until })
  );
  assert.ok(lost._tag === "Failure");
  const kept = await run(call(listSnoozed, {}));
  assert.ok(kept._tag === "Success");
  assert.deepEqual(
    kept.success.snoozed.map((each) => each.status),
    ["failed"]
  );
  await dispose();
});

await test("unsnoozing puts it back at once and stops the wait", async () => {
  const harness = gmail(() => ok({ id: "t1" }));
  const { dispose, run } = harness.runtime();
  const created = await run(
    call(createSnoozed, {
      account: "work",
      thread_id: "t1",
      until: new Date(Date.now() + 3_600_000).toISOString(),
    })
  );
  assert.ok(created._tag === "Success");
  const cancelled = await run(call(cancelSnoozed, { id: created.success.id }));
  assert.ok(cancelled._tag === "Success");
  assert.equal(cancelled.success.status, "cancelled");
  assert.deepEqual(harness.sent.at(-1)?.body, {
    addLabelIds: ["INBOX", "UNREAD"],
    removeLabelIds: [],
  });
  const open = await run(call(listSnoozed, {}));
  assert.ok(open._tag === "Success");
  assert.deepEqual(open.success.snoozed, []);
  await dispose();
});

await test("blocking is a filter to Spam, or to the trash where Gmail refuses Spam in a filter", async () => {
  let refuseSpam = false;
  const filters: unknown[] = [];
  const { run, sent } = gmail((request) => {
    if (request.method === "POST") {
      const labels = at(request.body, "action", "addLabelIds");
      if (refuseSpam && Array.isArray(labels) && labels.includes("SPAM")) {
        return refused(400, "Invalid label SPAM in AddLabelIds");
      }
      const made = {
        action: at(request.body, "action"),
        criteria: at(request.body, "criteria"),
        id: `f${filters.length + 1}`,
      };
      filters.push(made);
      return ok(made);
    }
    if (request.method === "DELETE") {
      return { body: null, status: 204 };
    }
    return ok({ filter: filters });
  });
  const blocked = await run(
    call(blockSender, { address: "spammer@example.com" })
  );
  assert.ok(blocked._tag === "Success");
  assert.deepEqual(sent[0]?.body, {
    action: { addLabelIds: ["SPAM"], removeLabelIds: ["INBOX"] },
    criteria: { from: "spammer@example.com" },
  });
  refuseSpam = true;
  await run(call(blockSender, { address: "other@example.com" }));
  assert.deepEqual(at(sent.at(-1)?.body, "action"), {
    addLabelIds: ["TRASH"],
    removeLabelIds: ["INBOX"],
  });
  const list = await run(call(listBlocked, {}));
  assert.ok(list._tag === "Success");
  assert.deepEqual(
    list.success.blocked.map((each) => each.address),
    ["spammer@example.com", "other@example.com"]
  );
  const unblocked = await run(
    call(unblockSender, { address: "SPAMMER@example.com" })
  );
  assert.ok(unblocked._tag === "Success");
  assert.equal(unblocked.success.removed, 1);
  assert.equal(sent.at(-1)?.path, `${ME}/settings/filters/f1`);
});

const listMessage = (headers: { name: string; value: string }[]) =>
  ok({ id: "m1", payload: { headers }, threadId: "t1" });

await test("unsubscribing sends the email List-Unsubscribe names", async () => {
  const { run, sent } = gmail((request) =>
    request.path.endsWith("/messages/m1")
      ? listMessage([
          {
            name: "List-Unsubscribe",
            value:
              "<mailto:leave@example.com?subject=remove%20me>, <https://example.com/u/1>",
          },
        ])
      : ok({ id: "m2", threadId: "t2" })
  );
  const result = await run(call(unsubscribe, { message_id: "m1" }));
  assert.ok(result._tag === "Success");
  assert.equal(result.success.done, true);
  assert.equal(result.success.method, "mailto");
  const send = sent.find((each) => each.path.endsWith("/messages/send"));
  const sentRaw = at(send?.body, "raw");
  const raw = Buffer.from(
    typeof sentRaw === "string" ? sentRaw : "",
    "base64url"
  ).toString("utf-8");
  assert.match(raw, /^To: leave@example\.com$/mu);
  assert.match(raw, /^Subject: remove me$/mu);
});

await test("an unsubscribe address that cannot be read is a typed refusal, not a crash", async () => {
  const { run, sent } = gmail(() =>
    listMessage([
      { name: "List-Unsubscribe", value: "<mailto:%E0@example.com>" },
    ])
  );
  const result = await run(call(unsubscribe, { message_id: "m1" }));
  assert.ok(
    result._tag === "Failure" && result.failure._tag === "InvalidMessage"
  );
  assert.equal(sent.length, 1);
});

await test("a web-only unsubscribe answers the link, and says what it would take to follow it", async () => {
  const { run, sent } = gmail(() =>
    listMessage([
      { name: "List-Unsubscribe", value: "<https://example.com/u/1>" },
      { name: "List-Unsubscribe-Post", value: "List-Unsubscribe=One-Click" },
    ])
  );
  const result = await run(call(unsubscribe, { message_id: "m1" }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    [
      result.success.done,
      result.success.method,
      result.success.one_click,
      result.success.url,
    ],
    [false, "https", true, "https://example.com/u/1"]
  );
  assert.equal(sent.length, 1);
});

await test("what Google's API does not offer refuses with the route planned for it", async () => {
  const { run, sent } = gmail(() => ok({}));
  const mute = await run(call(muteThread, { account: "work", ids: ["t1"] }));
  assert.ok(mute._tag === "Failure" && mute.failure instanceof NotOffered);
  assert.match(mute.failure.route, /browser worker/u);
  const empty = await run(call(emptyTrash, {}));
  assert.ok(empty._tag === "Failure" && empty.failure instanceof NotOffered);
  assert.match(empty.failure.reason, /mail\.google\.com/u);
  assert.deepEqual(sent, []);
});
