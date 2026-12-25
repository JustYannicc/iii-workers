// What a person does in Gmail that the API offers only in pieces, or not at all: tabs, spam and
// importance as labels; snooze on the workflow engine; blocking by a filter; unsubscribing by
// List-Unsubscribe; and the refusals that name what is missing.
import assert from "node:assert/strict";

import { Effect, Predicate } from "effect";
import { call, waitFor } from "iii-effect";
import { test } from "vitest";

import {
  blockSender,
  cancelSnoozed,
  createSnoozed,
  howToUnsubscribe,
  listBlocked,
  listSnoozed,
  ConflictingChanges,
  modifyMessages,
  muteThread,
  NotOffered,
  NotWhatWasApproved,
  emptyTrash,
  unblockSender,
  unsubscribe,
} from "../src/contracts.ts";
import { once } from "./gate.ts";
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

test("not spam, importance and an inbox tab are label changes", async () => {
  const { run, sent } = gmail(() => ok({ id: "m1", threadId: "t1" }));
  await run(
    call(modifyMessages, {
      category: "promotions",
      ids: ["m1"],
      important: true,
      spam: false,
    })
  );
  assert.deepEqual(sent.at(-1)?.body, {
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
});

test("changes that would add and remove the same label are refused before Gmail is asked", async () => {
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

test("a snooze archives now and brings the conversation back, unread, at its time", async () => {
  const harness = gmail(() =>
    ok({ id: "t1", messages: [{ id: "m1", threadId: "t1" }] })
  );
  const { dispose, run } = harness.runtime();
  const until = new Date(Date.now() + 300).toISOString();
  const created = await run(
    call(createSnoozed, { account: "work", thread_id: "t1", until })
  );
  assert.ok(created._tag === "Success");
  assert.deepEqual(harness.sent[1]?.body, {
    addLabelIds: [],
    ids: ["m1"],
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
    ids: ["m1"],
    removeLabelIds: [],
  });
  assert.equal(harness.sent.at(-1)?.path, `${ME}/messages/batchModify`);
  await dispose();
});

test("a snooze Gmail refuses leaves no row; one whose answer was lost stays, failed, to be put back", async () => {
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

test("unsnoozing puts it back at once and stops the wait", async () => {
  const harness = gmail(() =>
    ok({ id: "t1", messages: [{ id: "m1", threadId: "t1" }] })
  );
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
    ids: ["m1"],
    removeLabelIds: [],
  });
  const open = await run(call(listSnoozed, {}));
  assert.ok(open._tag === "Success");
  assert.deepEqual(open.success.snoozed, []);
  await dispose();
});

test("blocking is a filter to Spam, or to the trash where Gmail refuses Spam in a filter", async () => {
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
  assert.deepEqual(unblocked.success.removed, ["f1"]);
  assert.deepEqual(unblocked.success.before, [
    { address: "spammer@example.com", filter_id: "f1", to: "spam" },
  ]);
  assert.equal(sent.at(-1)?.path, `${ME}/settings/filters/f1`);
});

const listMessage = (headers: { name: string; value: string }[]) =>
  ok({ id: "m1", payload: { headers }, threadId: "t1" });

const LEAVE = {
  body: "unsubscribe",
  from: "news@example.com",
  subject: "remove me",
  to: ["leave@example.com"],
};
const NEWS = listMessage([
  { name: "From", value: "News <news@example.com>" },
  {
    name: "List-Unsubscribe",
    value:
      "<mailto:leave@example.com?subject=remove%20me>, <https://example.com/u/1>",
  },
]);

test("unsubscribing sends the email List-Unsubscribe names, as the person read it", async () => {
  const { run, sent } = gmail((request) =>
    request.path.endsWith("/messages/m1")
      ? NEWS
      : ok({ id: "m2", labelIds: ["SENT"], threadId: "t2" })
  );
  const ways = await run(call(howToUnsubscribe, { message_id: "m1" }));
  assert.ok(ways._tag === "Success", JSON.stringify(ways));
  assert.deepEqual(ways.success, {
    mail: LEAVE,
    one_click: false,
    url: "https://example.com/u/1",
  });
  const result = await run(once(unsubscribe, { ...LEAVE, message_id: "m1" }));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.id, "m2");
  const send = sent.find((each) => each.path.endsWith("/messages/send"));
  const sentRaw = at(send?.body, "raw");
  const raw = Buffer.from(
    typeof sentRaw === "string" ? sentRaw : "",
    "base64url"
  ).toString("utf-8");
  assert.match(raw, /^To: leave@example\.com$/mu);
  assert.match(raw, /^Subject: remove me$/mu);
});

test("a mail to unsubscribe with that the message does not name is not sent", async () => {
  const { run, sent } = gmail(() => NEWS);
  for (const other of [
    { to: ["boss@example.com"] },
    { subject: "I quit" },
    { body: "I quit" },
    { from: "shop@example.com" },
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one call after the other.
    const result = await run(
      once(unsubscribe, { ...LEAVE, message_id: "m1", ...other })
    );
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NotWhatWasApproved,
      JSON.stringify(other)
    );
  }
  assert.ok(sent.every(({ method }) => method === "GET"));
});

test("an unsubscribe address that cannot be read is none, not a crash", async () => {
  const { run } = gmail(() =>
    listMessage([
      { name: "List-Unsubscribe", value: "<mailto:%E0@example.com>" },
    ])
  );
  const ways = await run(call(howToUnsubscribe, { message_id: "m1" }));
  assert.ok(ways._tag === "Success");
  assert.equal(ways.success.mail, null);
});

test("a web-only unsubscribe answers the link, and nothing is sent for it", async () => {
  const { run, sent } = gmail(() =>
    listMessage([
      { name: "List-Unsubscribe", value: "<https://example.com/u/1>" },
      { name: "List-Unsubscribe-Post", value: "List-Unsubscribe=One-Click" },
    ])
  );
  const ways = await run(call(howToUnsubscribe, { message_id: "m1" }));
  assert.ok(ways._tag === "Success");
  assert.deepEqual(ways.success, {
    mail: null,
    one_click: true,
    url: "https://example.com/u/1",
  });
  const result = await run(once(unsubscribe, { ...LEAVE, message_id: "m1" }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof NotWhatWasApproved
  );
  assert.ok(sent.every(({ method }) => method === "GET"));
});

test("what this worker cannot do refuses with another route", async () => {
  const { run, sent } = gmail(() => ok({}));
  const mute = await run(call(muteThread, { account: "work", ids: ["t1"] }));
  assert.ok(mute._tag === "Failure" && mute.failure instanceof NotOffered);
  assert.match(mute.failure.route, /browser worker/u);
  const empty = await run(call(emptyTrash, {}));
  assert.ok(empty._tag === "Failure" && empty.failure instanceof NotOffered);
  assert.match(empty.failure.reason, /does not do it yet/u);
  assert.deepEqual(sent, []);
});
