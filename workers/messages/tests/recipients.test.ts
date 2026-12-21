import assert from "node:assert/strict";

import { test } from "vitest";

import { seenBy } from "../src/approval-labels.ts";
import { recipientsOf } from "../src/recipients.ts";

const uuid = "aaaaaaaa-0000-4000-8000-111111111111";
const ghost = `@signal_${uuid}:example.org`;
const direct = (name: string, id = ghost, network = "Signal") =>
  recipientsOf({
    account: "acc",
    id: "room",
    kind: "direct",
    network,
    participant_count: 2,
    participants: [{ id, name }],
    title: name,
    unread_count: 0,
  });

test("Signal keeps a fitting name and handle verbatim and shortens only the overflowing name", () => {
  const exact = "🦊".repeat(41);
  assert.equal(direct("Ada"), `Ada (${ghost})`);
  assert.equal(direct(exact), `${exact} (${ghost})`);
  assert.equal(
    direct(`${exact}x`, ghost, " signal "),
    `${"🦊".repeat(40)}… (${ghost})`
  );
  assert.equal(direct("A".repeat(80), uuid), `${"A".repeat(60)}… (${uuid})`);
});

test("a UUID crossing the name cut and an oversized Matrix server never leave a partial id", () => {
  const label = direct(`Long name ${uuid} more`);
  assert.equal(
    seenBy("Signal", label),
    "Long name … (Signal user #69b26a8a71ab on example.org)"
  );
  const oversized = direct(
    "Ada",
    `@signal_${uuid}:${"a".repeat(60)}.example.org`
  );
  assert.equal(oversized.length, 100);
  assert.equal(
    seenBy("Signal", oversized),
    `Signal user #69b26a8a71ab on ${"a".repeat(54)}…`
  );
});

test("other networks and ordinary handles keep their original clipping", () => {
  const name = "A".repeat(110);
  const clipped = `${"A".repeat(99)}…`;
  assert.equal(direct(name, ghost, "WhatsApp"), clipped);
  assert.equal(direct(name, ghost, "X"), clipped);
  assert.equal(direct(name, "+15550100"), clipped);
});

test("a pending Signal group with fitting labels keeps its original member list", () => {
  const name = "🦊".repeat(30);
  const member = { id: ghost, name };
  const shown = recipientsOf({
    account: "acc",
    id: "room",
    kind: "group",
    network: "Signal",
    participant_count: 3,
    participants: [member, { id: ghost.replace("aaaaaaaa", "bbbbbbbb"), name }],
    title: "Family",
    unread_count: 0,
  });
  assert.equal(
    shown,
    `a group of 2 besides the account: ${name} (${ghost}), and 1 more`
  );
});
