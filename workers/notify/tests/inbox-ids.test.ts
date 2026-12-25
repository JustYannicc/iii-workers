import assert from "node:assert/strict";

import { test } from "vitest";

import {
  heldCallDeliveryIds,
  inboxDeliveryIds,
  inboxNoticeKey,
  inboxReminderKey,
} from "../src/inbox-ids.ts";

const call = { askedAt: 1000, id: "ny_a_1_s.c" };

// Written out, since receipts are stored under them: a change here is a second message for all that waits.
const READ =
  "notify/9f7d95046d328a86bcc0e512ace436379c5b65fc018e37cbe75779e0b2a5d255";
const UNREAD =
  "notify/215b31298e335fed1f85ca283fa6c328d74288a8312782e14504ac0b2f004230";
const OTHER =
  "notify/a87fdefc8156aa0916f58923c244828f0ad498e19b6f07009876de60193d5638";
const READ_IDS = [
  "870d7344e6cebf52a6e3176ff95819b6d1c7c24dc3e231b34ca80c3b71b605ea",
  "6ff47b726c54f9a147afc7b00f9ab97ff5672847f8be8f102f36a05982a78324",
];
const UNREAD_IDS = [
  "edea5e907fa5cbe54867229a06a66b79f94d2eb5d38dabafdefd1414aa6786ea",
  "45ee6f8a13ee52f48e09fd053b37b1653614e23bee33a3874160b62f0f51859d",
];
const REMINDER_IDS = [
  "d4782ecf1509387763d216d8a1557df053d677d1614b99bdca2d796f2224e359",
  "c3251fe555b8efa28d111942153701e8698ec99cda4ed0c88aeb0c64e63a9f2b",
];

test("the keys and ids of Inbox's notices stay what they are", () => {
  assert.equal(inboxNoticeKey({ ...call, about: "call" }), READ);
  assert.equal(inboxNoticeKey({ ...call, about: "unread-call" }), UNREAD);
  assert.equal(inboxNoticeKey({ ...call, about: "other" }), OTHER);
  assert.deepEqual(inboxDeliveryIds(READ), READ_IDS);
});

test("a held call may have been told under six ids, its reminder's among them, and a later request under the same id has others", () => {
  assert.deepEqual(heldCallDeliveryIds(call), [
    ...READ_IDS,
    ...UNREAD_IDS,
    ...REMINDER_IDS,
  ]);
  assert.equal(inboxReminderKey(READ), `remind/${READ}`);
  const later = new Set(heldCallDeliveryIds({ ...call, askedAt: 2000 }));
  assert.ok(heldCallDeliveryIds(call).every((id) => !later.has(id)));
});

test("only a held call's key says when it was asked", () => {
  const question = { about: "other", askedAt: 1000, id: "ny_q" } as const;
  assert.equal(
    inboxNoticeKey(question),
    inboxNoticeKey({ ...question, askedAt: 2000 })
  );
});
