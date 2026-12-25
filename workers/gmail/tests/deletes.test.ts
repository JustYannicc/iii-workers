// What is deleted for good goes only once the person approved exactly that, and only while it is still
// what they read.
import assert from "node:assert/strict";

import type { FunctionSpec } from "iii-effect/contract";
import { NeedsPersonApproval } from "person-approval/contract";
import { test } from "vitest";

import {
  blockSender,
  deleteDraft,
  deleteForever,
  deleteLabel,
  deleteSendAs,
  deleteSmime,
  describeBlockSender,
  describeDeleteDraft,
  describeDeleteForever,
  describeDeleteLabel,
  describeDeleteSmime,
  describeObliterateCseKeyPair,
  describeSaveTemplate,
  DraftNotFound,
  emptySpam,
  emptyTrash,
  NotOffered,
  NotWhatWasApproved,
  obliterateCseKeyPair,
  saveTemplate,
} from "../src/contracts.ts";
import { allowed, denied, lineOf, runs } from "./approvals.ts";
import type { Route } from "./approvals.ts";
import { draftOf } from "./drafts-there.ts";

const ME = "/gmail/v1/users/me";
const SMIME = `${ME}/settings/sendAs/bo%40example.com/smimeInfo/k1`;
const KEYS = `${ME}/settings/cse/keypairs/k1`;

const THERE = new Map<string, ReturnType<Route>>([
  [`${ME}/drafts/r1`, draftOf()],
  [`${ME}/labels/Label_7`, { id: "Label_7", name: "Receipts" }],
  [
    SMIME,
    {
      expiration: "1798700000000",
      id: "k1",
      isDefault: true,
      issuerCn: "Example CA",
    },
  ],
  [KEYS, { keyPairId: "k1", subjectEmailAddresses: ["bo@example.com"] }],
]);
const gmail: Route = ({ method, path }) =>
  method === "GET" ? THERE.get(path) : {};

const DRAFT = {
  id: "r1",
  message_id: "m9",
  snippet: "",
  subject: "Hi",
  to: "Ada <ada@example.com>",
};
const LABEL = { id: "Label_7", name: "Receipts" };
const CERTIFICATE = {
  expiration: "1798700000000",
  id: "k1",
  isDefault: true,
  issuerCn: "Example CA",
  sendAsEmail: "bo@example.com",
};
const PAIR = { keyPairId: "k1", subjectEmailAddresses: ["bo@example.com"] };

/** One delete: as the person read it, with something else than they read, and without their yes. */
const heldTo = <
  I extends object,
  O,
  E extends Error & { readonly _tag: string },
>(
  contract: FunctionSpec<I, O, E>,
  input: I,
  gone: readonly [method: string, path: string],
  others: readonly Partial<I>[]
) => {
  test(`${contract.id} deletes once approved, and only what the person read`, async () => {
    const done = await allowed(contract, input, gmail);
    assert.equal(done.failure, undefined);
    assert.deepEqual(
      done.changes.map(({ method, path }) => [method, path]),
      [gone]
    );
    for (const other of others) {
      // oxlint-disable-next-line no-await-in-loop -- one call after the other.
      const { changes, failure } = await allowed(
        contract,
        { ...input, ...other },
        gmail
      );
      assert.ok(failure instanceof NotWhatWasApproved, JSON.stringify(other));
      assert.deepEqual(changes, []);
    }
    for (const { failure, sent } of [
      await denied(contract, input, gmail),
      await runs(contract, input, gmail),
    ]) {
      assert.ok(failure instanceof NeedsPersonApproval, String(failure));
      assert.deepEqual(sent, []);
    }
  });
};

heldTo(
  deleteDraft,
  DRAFT,
  ["DELETE", `${ME}/drafts/r1`],
  [
    { message_id: "m8" },
    { snippet: "Bye" },
    { subject: null },
    { to: "cy@example.com" },
  ]
);
heldTo(
  deleteLabel,
  LABEL,
  ["DELETE", `${ME}/labels/Label_7`],
  [{ name: "Taxes" }]
);
heldTo(
  deleteSmime,
  CERTIFICATE,
  ["DELETE", SMIME],
  [
    { expiration: "1898700000000" },
    { isDefault: false },
    { issuerCn: "Another CA" },
  ]
);
heldTo(
  obliterateCseKeyPair,
  PAIR,
  ["POST", `${KEYS}:obliterate`],
  [{ subjectEmailAddresses: [] }, { subjectEmailAddresses: ["cy@example.com"] }]
);

test("a draft that is gone already says so", async () => {
  const { changes, failure } = await allowed(
    deleteDraft,
    { ...DRAFT, id: "r2" },
    gmail
  );
  assert.ok(failure instanceof DraftNotFound, String(failure));
  assert.deepEqual(changes, []);
});

test("a sender is blocked only once the person approved it", async () => {
  const input = { address: "spammer@example.com" };
  const { failure, sent } = await denied(blockSender, input, gmail);
  assert.ok(failure instanceof NeedsPersonApproval);
  assert.deepEqual(sent, []);
});

test("the line says what goes, and that nothing brings it back", async () => {
  const lines = await Promise.all([
    lineOf(describeDeleteDraft, { ...DRAFT, snippet: "Happy holidays" }),
    lineOf(describeDeleteLabel, LABEL),
    lineOf(describeBlockSender, { address: "spammer@example.com" }),
    lineOf(describeDeleteSmime, CERTIFICATE),
    lineOf(describeObliterateCseKeyPair, PAIR),
    lineOf(describeSaveTemplate, { draft_id: "r1", replace_id: "t1" }),
    lineOf(describeDeleteForever, { ids: ["m1", "m2"] }),
  ]);
  assert.deepEqual(
    lines.map((line) => line.replace(/\. As default account$/u, "")),
    [
      'Delete a draft FOR GOOD, not to the bin, with any files in it; a send scheduled of it does not go out: subject "Hi", to "Ada <ada@example.com>", text "Happy holidays"',
      'Delete the label "Receipts" FOR GOOD and take it off every mail. The mails stay, but nothing says any more which of them had it',
      'Keep all later mail from "spammer@example.com" out of the inbox: it goes to SPAM, or to the BIN where Gmail takes no Spam in a filter, and is GONE after 30 days',
      'Delete an S/MIME certificate of "bo@example.com" and its key FOR GOOD: "k1", issued by "Example CA", valid until 2026-12-31, the one the address uses. Only somebody who has its file can add it again',
      'Destroy the encryption key pair "k1" of "bo@example.com" FOR GOOD: mail encrypted with it can never be read again, not by an administrator either',
      'Save the draft "r1" as a template, over the template "t1", which is then GONE for good',
      'Delete 2 mails FOR GOOD, not to the bin: "m1", "m2"',
    ]
  );
});

test("the deletes this worker does not do refuse without asking anybody", async () => {
  for (const { failure, sent } of [
    await runs(deleteForever, { ids: ["m1"] }, gmail),
    await runs(deleteSendAs, { sendAsEmail: "bo@example.com" }, gmail),
    await runs(emptySpam, {}, gmail),
    await runs(emptyTrash, {}, gmail),
    await runs(saveTemplate, { draft_id: "r1" }, gmail),
  ]) {
    assert.ok(failure instanceof NotOffered, String(failure));
    assert.deepEqual(sent, []);
  }
});
