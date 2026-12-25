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
  getDraft,
  listDrafts,
  NotOffered,
  NotWhatWasApproved,
  obliterateCseKeyPair,
  saveTemplate,
} from "../src/contracts.ts";
import { allowed, denied, lineOf, linesOf, runs } from "./approvals.ts";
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
  bcc: [],
  cc: [],
  id: "r1",
  message_id: "m9",
  snippet: "",
  subject: "Hi",
  to: ["Ada <ada@example.com>"],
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
    { bcc: ["cy@example.com"] },
    { cc: ["cy@example.com"] },
    { message_id: "m8" },
    { snippet: "Bye" },
    { subject: null },
    { to: ["cy@example.com"] },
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

test("a draft that goes between the look and the deletion says so too", async () => {
  const { changes, failure } = await allowed(deleteDraft, DRAFT, (sent) =>
    sent.method === "GET" ? gmail(sent) : undefined
  );
  assert.ok(failure instanceof DraftNotFound, String(failure));
  assert.equal(changes.length, 1);
});

test("a draft Gmail gives without its headers is not deleted", async () => {
  const { changes, failure } = await allowed(
    deleteDraft,
    { ...DRAFT, subject: null, to: [] },
    () => ({ id: "r1", message: { id: "m9", threadId: "t9" } })
  );
  assert.ok(failure instanceof NotWhatWasApproved, String(failure));
  assert.deepEqual(changes, []);
});

test("a deleted label says how it looked", async () => {
  const { result } = await allowed(deleteLabel, LABEL, ({ method }) =>
    method === "GET"
      ? {
          color: { backgroundColor: "#000000", textColor: "#ffffff" },
          labelListVisibility: "labelHide",
          name: "Receipts",
        }
      : {}
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, {
    before: {
      background_color: "#000000",
      label_list_visibility: "labelHide",
      message_list_visibility: null,
      name: "Receipts",
      text_color: "#ffffff",
    },
    id: "Label_7",
  });
});

test("whom a draft is to is said whole, copies too, or how many more there are", async () => {
  const copied = {
    ...DRAFT,
    bcc: ["di@example.com"],
    cc: ["Cy <cy@example.com>", "fay@example.com"],
    to: [],
  };
  const { id: _, ...read } = copied;
  const answer = {
    ...draftOf(),
    message: {
      id: "m9",
      payload: {
        headers: [
          { name: "Subject", value: "Hi" },
          { name: "Cc", value: "Cy <cy@example.com>" },
          { name: "cc", value: "fay@example.com" },
          { name: "Bcc", value: "di@example.com" },
        ],
      },
      threadId: "t9",
    },
  };
  const route: Route = ({ path }) =>
    path.endsWith("/drafts") ? { drafts: [answer] } : answer;
  const listed = await runs(listDrafts, {}, route);
  assert.ok(listed.result._tag === "Success", JSON.stringify(listed.result));
  assert.deepEqual(listed.result.success.drafts[0]?.deletable, read);
  const got = await runs(getDraft, { id: "r1" }, route);
  assert.ok(got.result._tag === "Success", JSON.stringify(got.result));
  assert.deepEqual(got.result.success.deletable, read);
  const many = Array.from(
    { length: 40 },
    (__, at) => `Person ${at} <person${at}@example.com>`
  );
  const [copies, nobody, two, short, forty, long, unusual, escaped] =
    await linesOf(describeDeleteDraft, [
      copied,
      { ...DRAFT, to: [] },
      {
        ...DRAFT,
        to: [
          "Ada Lovelace <ada.lovelace@example.com>",
          "Bo Example <bo.example@example.com>",
        ],
      },
      {
        ...DRAFT,
        snippet: "Dear Ada, here is the contract we talked about. ".repeat(3),
        subject: "Signed contract for the new office",
        to: ["Ada Lovelace <ada.lovelace@example.com>"],
      },
      { ...DRAFT, to: many },
      { ...DRAFT, to: [`${"a".repeat(250)}@example.com`] },
      { ...DRAFT, to: ["\u0430da@example.com"] },
      { ...DRAFT, snippet: "Don&#39;t &amp;lt; me" },
    ]);
  assert.match(
    copies ?? "",
    /scheduled.*: subject "Hi", no To, Cc "Cy <cy@example\.com>", Cc "fay@example\.com", BCC "di@example\.com", no text/u
  );
  assert.match(
    nobody ?? "",
    /bin, any files in it too: .*, to nobody, no text/u
  );
  assert.match(
    two ?? "",
    /to "Ada Lovelace <ada\.lovelace@example\.com>", "Bo Example <bo\.example@example\.com>"/u
  );
  assert.match(
    short ?? "",
    /^Delete a draft FOR GOOD, not to the bin, any files in it too, a scheduled send stops: subject/u
  );
  assert.match(
    forty ?? "",
    /to "person0@example\.com", (?:"person\d+@example\.com", )+and \d+ more, /u
  );
  assert.match(long ?? "", /to 1 who do not fit here/u);
  assert.match(unusual ?? "", /ADDRESS WITH UNUSUAL LETTERS/u);
  assert.match(escaped ?? "", /text "Don't &lt; me"/u);
  for (const line of [copies, two, short, forty, long, unusual, escaped]) {
    assert.ok((line ?? "").length <= 256, line);
    assert.doesNotMatch(line ?? "", /refused/iu);
  }
  const { changes } = await allowed(
    deleteDraft,
    { ...DRAFT, to: many },
    ({ method }) =>
      method === "GET" ? draftOf({}, { To: many.join(", ") }) : {}
  );
  assert.equal(changes.length, 1);
});

test("what is too long to be shown whole is left to Gmail", async () => {
  const name = "a long name ".repeat(20);
  assert.match(
    await lineOf(describeDeleteLabel, { ...LABEL, name }),
    /REFUSED.*delete it in Gmail/u
  );
  const { failure } = await runs(deleteLabel, { ...LABEL, name }, gmail);
  assert.match(String(failure), /delete it in Gmail/u);
});

test("only one address is blocked, never a search", async () => {
  for (const address of [
    "-friend@example.com",
    "*@example.com",
    "a@example.com|b@example.com",
    "a@example.com,b@example.com",
    "{a@example.com",
    '"a"@example.com',
    "(a)@example.com",
    "to:me@example.com",
    "a@example.com;b@example.com",
    "a@example.com@example.org",
    "a<b@example.com",
    "a\u200Bb@example.com",
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one call after the other.
    const { failure, sent } = await runs(blockSender, { address }, gmail);
    assert.equal(failure?._tag, "CallFailed", address);
    assert.deepEqual(sent, []);
  }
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
      'Delete a draft FOR GOOD, not to the bin, any files in it too, a send scheduled of it does not go out: subject "Hi", to "Ada <ada@example.com>", text "Happy holidays"',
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
