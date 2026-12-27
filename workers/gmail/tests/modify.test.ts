// Changing mail: whatever may have changed can be undone from the answer, however far it came.
import assert from "node:assert/strict";

import type { Answer, Sent } from "connect/testing";
import { Schema } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  modifyMessages,
  modifyThreads,
  unblockSender,
} from "../src/contracts.ts";
import { gmail, ok, refused } from "./harness.ts";
import { sendsMeet } from "./not-taken.ts";

const BUSY = refused(503, "Backend Error");
const FORBIDDEN = refused(403, "Forbidden");

const isRead = ({ method }: Sent) => method === "GET";
const idIn = ({ path }: Sent) => /\/(?<id>[mt]\d)/u.exec(path)?.groups?.id;

/** The messages a change names. */
const changedBy = ({ body }: Sent) =>
  Schema.decodeUnknownSync(Schema.Struct({ ids: Schema.Array(Schema.String) }))(
    body
  ).ids;

/** Mail in the inbox, `m1` starred, a conversation `t1` holding `m1`; `labels` changes them. */
const mailbox = (
  change: (request: Sent, labels: Map<string, string[]>) => Answer
) => {
  const labels = new Map([
    ["1", ["INBOX", "STARRED"]],
    ["2", ["INBOX", "UNREAD"]],
  ]);
  return gmail((request) => {
    if (!isRead(request)) {
      return change(request, labels);
    }
    if (request.path.endsWith("/labels")) {
      return ok({ labels: [{ id: "TRASH", name: "TRASH", type: "system" }] });
    }
    const id = idIn(request) ?? "";
    const message = {
      id: `m${id.slice(1)}`,
      labelIds: labels.get(id.slice(1)) ?? [],
      threadId: `t${id.slice(1)}`,
    };
    return ok(id.startsWith("m") ? message : { id, messages: [message] });
  });
};

test("nothing is changed for more than a hundred at once, whatever the change", async () => {
  const ids = Array.from({ length: 101 }, (_, at) => `m${at}`);
  for (const asked of [
    { add_labels: ["STARRED"] },
    { archive: true },
    { starred: true },
    { trash: false },
    { trash: true },
  ]) {
    for (const contract of [modifyMessages, modifyThreads]) {
      const { run, sent } = mailbox(() => ok({}));
      // oxlint-disable-next-line no-await-in-loop -- one call after the other.
      const result = await run(call(contract, { ids, ...asked }));
      assert.equal(result._tag, "Failure", JSON.stringify(asked));
      assert.equal(sent.length, 0);
    }
  }
});

test("a hundred are changed at once, and before says which had it", async () => {
  const ids = Array.from({ length: 100 }, (_, at) => `m${at}`);
  const { run, sent } = mailbox(() => ok({}));
  const result = await run(call(modifyMessages, { ids, starred: true }));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.before[0]?.label_id, "STARRED");
  assert.equal(result.success.changed.length, 100);
  assert.equal(sent.filter((each) => !isRead(each)).length, 1);
});

test("a refused change fails, since nothing changed", async () => {
  for (const contract of [modifyMessages, modifyThreads]) {
    const { run } = mailbox(() => FORBIDDEN);
    const ids = contract === modifyMessages ? ["m1", "m2"] : ["t1", "t2"];
    // oxlint-disable-next-line no-await-in-loop -- one call after the other.
    const result = await run(call(contract, { archive: true, ids }));
    assert.ok(result._tag === "Failure");
    assert.equal(result.failure._tag, "ServiceRefused");
  }
});

test.each([BUSY, refused(302, "Found")])(
  "a change Gmail did not answer for may have been made, and says what was before: $status",
  async (answer) => {
    const { run, sent } = mailbox(() => answer);
    const result = await run(
      call(modifyMessages, { archive: true, ids: ["m1", "m2"], trash: true })
    );
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.deepEqual(result.success.changed, []);
    assert.deepEqual(result.success.not_changed, []);
    assert.deepEqual(result.success.unknown, [
      { failure: "ServiceRefused", id: "m1" },
      { failure: "ServiceRefused", id: "m2" },
    ]);
    assert.deepEqual(result.success.before, [
      { label_id: "TRASH", message_ids: [] },
      { label_id: "INBOX", message_ids: ["m1", "m2"] },
    ]);
    assert.equal(sent.filter((each) => !isRead(each)).length, 1);
  }
);

test("each conversation is changed, not changed or unknown by itself", async () => {
  const { run } = mailbox((request) => {
    const [id] = changedBy(request);
    if (id === "m1") {
      return BUSY;
    }
    return id === "m2" ? FORBIDDEN : ok({});
  });
  const result = await run(
    call(modifyThreads, { ids: ["t1", "t2", "t3"], read: true, trash: true })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success.changed, ["t3"]);
  assert.deepEqual(result.success.not_changed, [
    { failure: "ServiceRefused", id: "t2" },
  ]);
  assert.deepEqual(result.success.unknown, [
    { failure: "ServiceRefused", id: "t1" },
  ]);
  assert.deepEqual(result.success.before, [
    { label_id: "TRASH", message_ids: [] },
    { label_id: "UNREAD", message_ids: ["m2"] },
  ]);
});

test("a message that comes into a conversation after the look is not changed", async () => {
  let messages = [{ id: "m1", labelIds: ["INBOX"], threadId: "t1" }];
  const { run, sent } = gmail((request) => {
    if (!isRead(request)) {
      return ok({});
    }
    const now = messages;
    messages = [...now, { id: "m2", labelIds: ["INBOX"], threadId: "t1" }];
    return ok({ id: "t1", messages: now });
  });
  const result = await run(call(modifyThreads, { ids: ["t1"], trash: true }));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(sent.filter((each) => !isRead(each)).flatMap(changedBy), [
    "m1",
  ]);
  assert.deepEqual(result.success.before, [
    { label_id: "TRASH", message_ids: [] },
  ]);
});

test("drafts take no labels: they are left out, and a conversation of them alone is not changed", async () => {
  const labels = new Map([
    ["m1", ["INBOX"]],
    ["m2", ["DRAFT"]],
    ["m3", ["DRAFT"]],
  ]);
  const messages = (ids: readonly string[]) =>
    ids.map((id) => ({ id, labelIds: labels.get(id) ?? [], threadId: "t1" }));
  const answer = (request: Sent) => {
    if (!isRead(request)) {
      return ok({});
    }
    const id = request.path.slice(-2);
    return id.startsWith("m")
      ? ok(messages([id])[0])
      : ok({ id, messages: messages(id === "t1" ? ["m1", "m2"] : ["m3"]) });
  };
  for (const [contract, ids] of [
    [modifyThreads, ["t1", "t2"]],
    [modifyMessages, ["m1", "m3"]],
  ] as const) {
    const { run, sent } = gmail(answer);
    // oxlint-disable-next-line no-await-in-loop -- one call after the other.
    const result = await run(call(contract, { archive: true, ids: [...ids] }));
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.deepEqual(result.success.changed, ids.slice(0, 1));
    assert.deepEqual(result.success.not_changed, [
      { failure: "OnlyDrafts", id: ids[1] },
    ]);
    assert.deepEqual(result.success.before, [
      { label_id: "INBOX", message_ids: ["m1"] },
    ]);
    assert.deepEqual(sent.filter((each) => !isRead(each)).flatMap(changedBy), [
      "m1",
    ]);
  }
  const { run, sent } = gmail(answer);
  const alone = await run(call(modifyThreads, { archive: true, ids: ["t2"] }));
  assert.ok(alone._tag === "Failure");
  assert.equal(alone.failure._tag, "OnlyDrafts");
  assert.ok(sent.every(isRead));
});

test("the bin says what Gmail took with it, as it is afterwards", async () => {
  for (const [takes, before] of [
    [[], [{ label_id: "TRASH", message_ids: [] }]],
    [
      ["INBOX", "STARRED"],
      [
        { label_id: "TRASH", message_ids: [] },
        { label_id: "INBOX", message_ids: ["m1"] },
        { label_id: "STARRED", message_ids: ["m1"] },
      ],
    ],
  ] as const) {
    for (const asked of [{ trash: true }, { add_labels: ["TRASH"] }]) {
      const { run } = mailbox((_, labels) => {
        const had = labels.get("1") ?? [];
        labels.set("1", [
          ...had.filter((each) => !takes.some((taken) => taken === each)),
          "TRASH",
        ]);
        return ok({});
      });
      // oxlint-disable-next-line no-await-in-loop -- one call after the other.
      const result = await run(call(modifyThreads, { ids: ["t1"], ...asked }));
      assert.ok(result._tag === "Success", JSON.stringify(result));
      assert.deepEqual(result.success.before, before);
    }
  }
});

test("when nobody can look afterwards, before says every label they had", async () => {
  let isChanged = false;
  const { run } = gmail((request) => {
    if (!isRead(request)) {
      isChanged = true;
      return ok({});
    }
    return isChanged
      ? BUSY
      : ok({ id: "m1", labelIds: ["INBOX", "Label_7"], threadId: "t1" });
  });
  const result = await run(call(modifyMessages, { ids: ["m1"], trash: true }));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success.changed, ["m1"]);
  assert.deepEqual(result.success.before, [
    { label_id: "TRASH", message_ids: [] },
    { label_id: "INBOX", message_ids: ["m1"] },
    { label_id: "Label_7", message_ids: ["m1"] },
  ]);
});

const block = (id: string, to: string) => ({
  action: { addLabelIds: [to], removeLabelIds: ["INBOX"] },
  criteria: { from: "ada@example.com" },
  id,
});

test("a change connect certainly never took is not made, and one that got no answer is unknown", async () => {
  const { intercept } = sendsMeet(["never", "lost"]);
  const { run } = gmail(
    (request) =>
      isRead(request)
        ? ok({ filter: [block("f1", "SPAM"), block("f2", "TRASH")] })
        : ok({}),
    { intercept }
  );
  const result = await run(call(unblockSender, { address: "ada@example.com" }));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const { not_changed, removed, unknown } = result.success;
  assert.deepEqual(
    [...not_changed, ...unknown].map(({ failure }) => failure),
    ["ServiceUnavailable", "ServiceUnavailable"]
  );
  assert.equal(not_changed.length, 1);
  assert.equal(unknown.length, 1);
  assert.deepEqual(removed, []);
});

/** Unblocks a sender two filters are of, with Gmail's answer to each delete. */
const unblock = async (first: Answer, second: Answer) => {
  const { run } = gmail((request) => {
    if (isRead(request)) {
      return ok({ filter: [block("f1", "SPAM"), block("f2", "TRASH")] });
    }
    return request.path.endsWith("/f1") ? first : second;
  });
  return await run(call(unblockSender, { address: "ada@example.com" }));
};

test("unblocking says which filters there were and which are left", async () => {
  const half = await unblock(ok({}), FORBIDDEN);
  assert.ok(half._tag === "Success", JSON.stringify(half));
  assert.deepEqual(half.success, {
    before: [
      { address: "ada@example.com", filter_id: "f1", to: "spam" },
      { address: "ada@example.com", filter_id: "f2", to: "trash" },
    ],
    not_changed: [{ failure: "ServiceRefused", id: "f2" }],
    removed: ["f1"],
    unknown: [],
  });
  const lost = await unblock(BUSY, FORBIDDEN);
  assert.ok(lost._tag === "Success", JSON.stringify(lost));
  assert.deepEqual(lost.success.unknown, [
    { failure: "ServiceRefused", id: "f1" },
  ]);
  assert.equal(lost.success.before.length, 2);
  const none = await unblock(FORBIDDEN, FORBIDDEN);
  assert.ok(none._tag === "Failure");
  assert.equal(none.failure._tag, "ServiceRefused");
});
