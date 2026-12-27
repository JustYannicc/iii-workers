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

test("other networks retain UUID references, and a long name is cut before its number", () => {
  const name = "A".repeat(110);
  const masked = `${"A".repeat(63)}… (@signal_#69b26a8a71ab:example.org)`;
  assert.equal(direct(name, ghost, "WhatsApp"), masked);
  assert.equal(direct(name, ghost, "X"), masked);
  assert.equal(direct(name, "+15550100"), `${"A".repeat(87)}… (+15550100)`);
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

test("a phone number and a short username stay whole beside a long name", () => {
  const name = "A".repeat(92);
  const first = direct(name, ghost, "Signal", "0791234567");
  const second = direct(name, ghost, "Signal", "0797654321");
  const cut = `${"A".repeat(86)}…`;
  assert.equal(seenBy("Signal", first), `${cut} (0791234567)`);
  assert.equal(seenBy("Signal", second), `${cut} (0797654321)`);
  assert.equal(
    seenBy("Signal", direct(name, "abcdef")),
    `${"A".repeat(90)}… (abcdef)`
  );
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

test("somebody who names themselves like a group, or like nobody, is still one person with their number", () => {
  for (const name of [
    "a group of 5 besides the account: Mum",
    " A group of 5 besides the account: Mum, Dad, Grandma, Uncle Bob, Aunt Eve, Cousin Al",
    "nobody but the account",
    "a chat of 2 besides the account: Mum",
    "others who are not known",
  ]) {
    assert.equal(
      direct(name, "+15550666", "WhatsApp"),
      "a WhatsApp contact (+15550666)"
    );
  }
  assert.match(
    direct("Mum", "nobody but the account", "WhatsApp"),
    /^Mum \(nobody but the account\)$/u
  );
  assert.match(
    direct(
      "nobody but the account",
      "contact",
      "WhatsApp",
      "nobody but the account"
    ),
    /^a WhatsApp contact \(#[0-9a-f]{12}\)$/u
  );
});

test("a name that holds another number and much space does not push the real one out", () => {
  const label = direct(`Mum (+15550100)${" ".repeat(84)}x`, "+15550666");
  assert.ok(label.endsWith("… (+15550666)"), label);
  assert.ok(label.length <= 100, label);
});

test("somebody without a name keeps the label's beginning, however long their id", () => {
  for (const length of [70, 85, 95, 120]) {
    assert.match(
      direct("x".repeat(length), "x".repeat(length), "WhatsApp"),
      /^a WhatsApp contact \(x+(?:… #[0-9a-f]{12})?\)$/u
    );
  }
});

test("the space around a name is not part of it", () => {
  assert.equal(direct("  Ada ", "+15550100", "WhatsApp"), "Ada (+15550100)");
});

const me = { id: "@iii:example.org", is_self: true, name: "Me" };
const other = { id: "+15550100", name: "Ada" };
const within = (
  kind: "direct" | "group",
  participants: Parameters<typeof recipientsOf>[0]["participants"],
  participant_count = participants.length
) =>
  recipientsOf({
    account: "acc",
    id: "room",
    kind,
    network: "WhatsApp",
    participant_count,
    participants,
    title: "Room",
    unread_count: 0,
  });

test("only a direct chat without anybody else is seen by nobody: a channel or a status is a group", () => {
  const twice = [me, { ...me, id: "@whatsapp_15550199:example.org" }];
  assert.equal(within("direct", twice), "nobody but the account");
  assert.equal(within("group", twice), "others who are not known");
  assert.equal(within("direct", []), "others who are not known");
  assert.equal(within("direct", [me], 5), "a chat of 4 besides the account");
});

test("somebody who is in a chat twice as themselves is not counted as another", () => {
  const twice = [me, { ...me, id: "@whatsapp_15550199:example.org" }, other];
  assert.equal(within("direct", twice), "Ada (+15550100)");
  assert.equal(
    within("group", twice),
    "a group of 1 besides the account: Ada (+15550100)"
  );
  assert.equal(
    within("direct", [me, other, { id: "+15550101", name: "Bob" }]),
    "a chat of 2 besides the account: Ada (+15550100), Bob (+15550101)"
  );
});
