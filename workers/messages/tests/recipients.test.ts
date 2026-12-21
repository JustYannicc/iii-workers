import assert from "node:assert/strict";

import { test } from "vitest";

import { seenBy } from "../src/approval-labels.ts";
import { recipientsOf } from "../src/recipients.ts";

const uuid = "aaaaaaaa-0000-4000-8000-111111111111";
const ghost = `@signal_${uuid}:example.org`;
const signalHandle = "Signal user #69b26a8a71ab on example.org";
const direct = (name: string, id = ghost, network = "Signal", phone?: string) =>
  recipientsOf({
    account: "acc",
    id: "room",
    kind: "direct",
    network,
    participant_count: 2,
    participants: [phone === undefined ? { id, name } : { id, name, phone }],
    title: name,
    unread_count: 0,
  });

test("Signal masks the handle before fitting the name into 100 code points", () => {
  const exact = "🦊".repeat(57);
  assert.equal(direct("Ada"), `Ada (${signalHandle})`);
  assert.equal(direct(exact), `${exact} (${signalHandle})`);
  assert.equal(
    direct(`${exact}x`, ghost, " signal "),
    `${"🦊".repeat(56)}… (signal user #69b26a8a71ab on example.org)`
  );
  assert.equal(
    direct("A".repeat(80), uuid),
    `${"A".repeat(71)}… (Signal user #69b26a8a71ab)`
  );
});

test("a UUID in the name and an oversized Matrix server never leave a partial id", () => {
  const label = direct(`Long name ${uuid} more`);
  assert.equal(label, `a Signal contact (${signalHandle})`);
  assert.equal(seenBy("Signal", label), label);
  const server = "a".repeat(80);
  const oversized = direct("Ada", `@signal_${uuid}:${server}.example.org`);
  assert.equal(oversized.length, 100);
  assert.ok(oversized.startsWith("Signal user #69b26a8a71ab on "));
  assert.ok(!oversized.includes("aaaaaaaa-"));
  assert.notEqual(
    oversized,
    direct("Ada", `@signal_${uuid}:${server}.example.net`)
  );
});

test("other networks retain UUID references while ordinary handles keep their clipping", () => {
  const name = "A".repeat(110);
  const masked = `${"A".repeat(63)}… (@signal_#69b26a8a71ab:example.org)`;
  assert.equal(direct(name, ghost, "WhatsApp"), masked);
  assert.equal(direct(name, ghost, "X"), masked);
  assert.equal(direct(name, "+15550100"), `${"A".repeat(99)}…`);
});

const groupOfTwo = (name: string) => {
  const member = { id: ghost, name };
  return recipientsOf({
    account: "acc",
    id: "room",
    kind: "group",
    network: "Signal",
    participant_count: 3,
    participants: [
      member,
      { id: "@signal_bbbbbbbb-0000-4000-8000-222222222222:example.org", name },
    ],
    title: "Family",
    unread_count: 0,
  });
};

test("a pending Signal group with fitting labels keeps its original member list", () => {
  const name = "🦊".repeat(30);
  assert.equal(
    groupOfTwo(name),
    `a group of 2 besides the account: ${name} (${signalHandle}), and 1 more`
  );
});

test("both members stay visible when a long name fits only after masking the handle", () => {
  const shown = groupOfTwo("🦊".repeat(50));
  assert.ok(shown.includes(signalHandle), shown);
  assert.ok(shown.includes("Signal user #f8a61aad9b0f on example.org"), shown);
  assert.ok(!shown.includes("more"), shown);
});

test("Signal keeps clipped phone digits and short usernames visible", () => {
  const name = "A".repeat(92);
  const first = direct(name, ghost, "Signal", "0791234567");
  const second = direct(name, ghost, "Signal", "0797654321");
  assert.equal(seenBy("Signal", first), `${name} (07912…`);
  assert.equal(seenBy("Signal", second), `${name} (07976…`);
  assert.equal(seenBy("Signal", direct(name, "abcdef")), `${name} (abcde…`);
});

test("pending Signal groups hide recognizable UUID fragments but keep phone digits", () => {
  const group =
    "a group of 3 besides the account: Ada (aaaaaaaa-0000-4…, Ada (@signal_a…, Ada (07912…";
  assert.equal(
    seenBy("Signal", group),
    "a group of 3 besides the account: Ada (incomplete Signal id), Ada (incomplete Signal id), Ada (07912…"
  );
});

test("an unnamed member with a long UUID username keeps its masked bridge prefix and full-handle reference", () => {
  const username = `@my_bridge_${uuid}:${"s".repeat(110)}.example.org`;
  const recipients = recipientsOf({
    account: "acc",
    id: "room",
    kind: "group",
    network: "WhatsApp",
    participant_count: 2,
    participants: [{ id: "contact", username }],
    title: "Group",
    unread_count: 0,
  });
  const summary = seenBy("WhatsApp", recipients);
  assert.ok(!summary.includes(uuid));
  assert.match(
    summary,
    /^a group of 1 besides the account: @my_bridge_#69b26a8a71ab:s+… #[0-9a-f]{12}$/u
  );
  assert.equal(summary.split(": ")[1]?.length, 98);
});

test("a dashed username that cannot be a UUID stays visible", () => {
  const label = "Ada (@telegram_cafe-babe…";
  assert.equal(seenBy("Telegram", label), label);
});

test("a clipped Signal handle in a WhatsApp chat keeps its digits", () => {
  const label = "Ada (@signal_12345678…";
  assert.equal(seenBy("WhatsApp", label), label);
});
