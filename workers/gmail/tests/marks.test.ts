// What runs and what is left to a function that asks: each split refuses before it changes
// anything, the asking half does it once approved, and what a change replaces comes back.
import assert from "node:assert/strict";

import type { Sent } from "connect/testing";
import { NeedsPersonApproval } from "person-approval/contract";
import { test } from "vitest";

import {
  AsksFirst,
  createAnyFilter,
  createCseIdentity,
  createScheduled,
  createFilter,
  deleteCseIdentity,
  deleteFilter,
  deleteForwardingFilter,
  describeCreateAnyFilter,
  describeImportMessage,
  describeCreateCseIdentity,
  describeCreateScheduled,
  describeReportSpam,
  describeSendDraft,
  FieldNotKnown,
  FieldNotTaken,
  getDraft,
  importMessage,
  insertMessage,
  LabelNotFound,
  listBlocked,
  modifyThreads,
  NotHandedBack,
  NotWhatWasApproved,
  sendDraft,
  setDefaultSmime,
  startWatch,
  turnOffVacation,
  unblockSender,
  updateAnyImap,
  updateCseIdentity,
  updateAnyPop,
  updateDraft,
  updateImap,
  updateLabel,
  updateLanguage,
  updatePop,
  updateSendAs,
  updateVacation,
} from "../src/contracts.ts";
import { allowed, denied, lineOf, runs, untyped } from "./approvals.ts";
import type { Route } from "./approvals.ts";
import { draftOf, SENDABLE } from "./drafts-there.ts";
import { b64 } from "./harness.ts";

const ME = "/gmail/v1/users/me";

const LABELS = {
  labels: [
    { id: "INBOX", name: "INBOX", type: "system" },
    { id: "SPAM", name: "SPAM", type: "system" },
    { id: "TRASH", name: "TRASH", type: "system" },
    { id: "Label_7", name: "Receipts", type: "user" },
  ],
};
const FORWARDS = {
  action: { addLabelIds: ["Label_7"], forward: "cy@example.com" },
  criteria: { from: "ada" },
  id: "f1",
};

/** Gmail with `now` at each path, and an echo of whatever is sent there. */
const there =
  (now: Readonly<Record<string, ReturnType<Route>>>): Route =>
  ({ method, path }: Sent) => {
    const at = path.slice(ME.length);
    if (method === "GET") {
      return at === "/labels" ? LABELS : now[at];
    }
    return method === "DELETE" ? {} : { id: "x1", name: "x", threadId: "t1" };
  };

const refusesFor = (
  failure: Error | undefined,
  reason: string,
  function_id: string,
  what: string
) => {
  assert.ok(failure instanceof AsksFirst, `${what}: ${String(failure)}`);
  assert.deepEqual(
    [failure.reason, failure.function_id],
    [reason, function_id]
  );
};

test("a filter that forwards, bins or marks as Spam is left to the one that asks", async () => {
  for (const [asked, reason] of [
    [{ forward: "cy@example.com" }, "forwards"],
    [{ add_labels: ["TRASH"] }, "bins"],
    [{ add_labels: ["trash"] }, "bins"],
    [{ add_labels: ["Spam"], archive: true }, "spam"],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one call after the other.
    const { changes, failure } = await runs(
      createFilter,
      { from: "ada", ...asked },
      there({})
    );
    refusesFor(
      failure,
      reason,
      "gmail::filters::create-any",
      JSON.stringify(asked)
    );
    assert.deepEqual(changes, []);
  }
});

test("a filter that asks takes its labels by name alone, and adds it once approved", async () => {
  const input = {
    add_labels: ["receipts"],
    forward: "cy@example.com",
    from: "ada",
  };
  const { changes, failure } = await allowed(createAnyFilter, input, there({}));
  assert.equal(failure, undefined);
  assert.deepEqual(changes[0]?.body, {
    action: {
      addLabelIds: ["Label_7"],
      forward: "cy@example.com",
      removeLabelIds: [],
    },
    criteria: { from: "ada" },
  });
  const byId = await allowed(
    createAnyFilter,
    { ...input, add_labels: ["Label_7"] },
    there({})
  );
  assert.ok(byId.failure instanceof LabelNotFound);
  assert.deepEqual(byId.changes, []);
  const no = await denied(createAnyFilter, input, there({}));
  assert.ok(no.failure instanceof NeedsPersonApproval);
  assert.deepEqual(no.sent, []);
});

test("deleting a filter hands it back, and one that forwards, or may, is left to the one that asks", async () => {
  const sorts = {
    action: { addLabelIds: ["Label_7"] },
    criteria: { from: "ada" },
    id: "f1",
  };
  const { changes, result } = await runs(
    deleteFilter,
    { id: "f1" },
    there({ "/settings/filters/f1": sorts })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.before.criteria.from, "ada");
  assert.deepEqual(result.success.before.add_label_ids, ["Label_7"]);
  assert.deepEqual(
    changes.map(({ method }) => method),
    ["DELETE"]
  );
  for (const filter of [FORWARDS, { criteria: { from: "ada" }, id: "f1" }]) {
    // oxlint-disable-next-line no-await-in-loop -- one call after the other.
    const kept = await runs(
      deleteFilter,
      { id: "f1" },
      there({ "/settings/filters/f1": filter })
    );
    refusesFor(
      kept.failure,
      "forwards",
      "gmail::filters::delete-forwarding",
      JSON.stringify(filter)
    );
    assert.deepEqual(kept.changes, []);
  }
});

const ALL_OF_IT = {
  add_labels: ["Receipts"],
  criteria: {
    exclude_chats: null,
    from: "ada",
    has_attachment: null,
    negated_query: null,
    query: null,
    size: null,
    size_comparison: null,
    subject: null,
    to: null,
  },
  forward: "cy@example.com",
  id: "f1",
  remove_labels: [],
};

test("a forwarding filter is deleted only when it is all the person read", async () => {
  const route = there({ "/settings/filters/f1": FORWARDS });
  const done = await allowed(deleteForwardingFilter, ALL_OF_IT, route);
  assert.equal(done.failure, undefined);
  assert.equal(done.changes.length, 1);
  for (const other of [
    { forward: "di@example.com" },
    { add_labels: [] },
    { remove_labels: ["INBOX"] },
    { criteria: { ...ALL_OF_IT.criteria, subject: "Invoice" } },
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one call after the other.
    const { changes, failure } = await allowed(
      deleteForwardingFilter,
      { ...ALL_OF_IT, ...other },
      route
    );
    assert.ok(failure instanceof NotWhatWasApproved, JSON.stringify(other));
    assert.deepEqual(changes, []);
  }
});

const BLOCK = {
  action: { addLabelIds: ["TRASH"], removeLabelIds: ["INBOX"] },
  criteria: { from: "ada@example.com" },
};

test("a person's own filter that does more than a block is no block, and unblocking leaves it", async () => {
  const route = there({
    "/settings/filters": {
      filter: [
        { ...BLOCK, id: "f1" },
        {
          ...BLOCK,
          criteria: { ...BLOCK.criteria, subject: "Invoice" },
          id: "f2",
        },
        {
          ...BLOCK,
          action: { ...BLOCK.action, forward: "cy@example.com" },
          id: "f3",
        },
      ],
    },
  });
  const listed = await runs(listBlocked, {}, route);
  assert.ok(listed.result._tag === "Success");
  assert.deepEqual(
    listed.result.success.blocked.map(({ filter_id }) => filter_id),
    ["f1"]
  );
  const { changes } = await runs(
    unblockSender,
    { address: "ada@example.com" },
    route
  );
  assert.deepEqual(
    changes.map(({ path }) => path),
    [`${ME}/settings/filters/f1`]
  );
});

test("IMAP and POP that would lose mail are left to the ones that ask, also when they do already", async () => {
  const others = { autoExpunge: false, enabled: true, maxFolderSize: 0 };
  const losing = there({
    "/settings/imap": { ...others, expungeBehavior: "deleteForever" },
    "/settings/pop": { accessWindow: "allMail", disposition: "trash" },
  });
  const harmless = there({
    "/settings/imap": { enabled: true, expungeBehavior: "archive" },
    "/settings/pop": { accessWindow: "allMail", disposition: "archive" },
  });
  for (const [route, input] of [
    [harmless, { expungeBehavior: "deleteForever" }],
    [losing, { enabled: true }],
    [losing, { expungeBehavior: "expungeBehaviorUnspecified" }],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one call after the other.
    const { changes, failure } = await runs(updateImap, input, route);
    refusesFor(
      failure,
      "deletes",
      "gmail::settings::imap::update-any",
      JSON.stringify(input)
    );
    assert.deepEqual(changes, []);
  }
  for (const [route, input] of [
    [harmless, { disposition: "trash" }],
    [losing, { accessWindow: "fromNowOn" }],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one call after the other.
    const { changes, failure } = await runs(updatePop, input, route);
    refusesFor(
      failure,
      "bins",
      "gmail::settings::pop::update-any",
      JSON.stringify(input)
    );
    assert.deepEqual(changes, []);
  }
  for (const expungeBehavior of ["archive", "trash"] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one call after the other.
    const { changes, result } = await runs(
      updateImap,
      { expungeBehavior },
      losing
    );
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.equal(result.success.before.expungeBehavior, "deleteForever");
    assert.deepEqual(changes[0]?.body, { ...others, expungeBehavior });
  }
});

test("IMAP and POP go to Gmail whole: what a call leaves out as it is now, or not at all", async () => {
  const imap = {
    autoExpunge: false,
    enabled: false,
    expungeBehavior: "archive",
    maxFolderSize: 1000,
  };
  const pop = { accessWindow: "fromNowOn", disposition: "archive" };
  const route = there({ "/settings/imap": imap, "/settings/pop": pop });
  const changed = [
    [await runs(updateImap, { maxFolderSize: 0 }, route), { maxFolderSize: 0 }],
    [await runs(updateImap, { enabled: true }, route), { enabled: true }],
    // Google's word for a value left open is none.
    [
      await runs(
        updateImap,
        { expungeBehavior: "expungeBehaviorUnspecified" },
        route
      ),
      {},
    ],
  ] as const;
  for (const [{ changes, failure }, more] of changed) {
    assert.equal(failure, undefined);
    assert.deepEqual(changes[0]?.body, { ...imap, ...more });
  }
  for (const input of [
    { disposition: "archive" },
    { accessWindow: "accessWindowUnspecified", disposition: "archive" },
    { accessWindow: "fromNowOn" },
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one call after the other.
    const { changes, failure } = await runs(updatePop, input, route);
    assert.equal(failure, undefined);
    assert.deepEqual(changes[0]?.body, pop, JSON.stringify(input));
  }
  // Gmail does not say the rest.
  const partly = there({
    "/settings/imap": { enabled: true, expungeBehavior: "archive" },
    "/settings/pop": { disposition: "archive" },
  });
  const [ofImap, ofPop] = [
    await runs(updateImap, { enabled: false }, partly),
    await runs(updatePop, { disposition: "markRead" }, partly),
  ];
  assert.ok(ofImap.failure instanceof FieldNotKnown);
  assert.deepEqual(ofImap.failure.fields, ["autoExpunge", "maxFolderSize"]);
  assert.ok(ofPop.failure instanceof FieldNotKnown);
  assert.deepEqual(ofPop.failure.fields, ["accessWindow"]);
  assert.deepEqual([...ofImap.changes, ...ofPop.changes], []);
});

test("the settings that ask are set once approved, and hand back what they replace", async () => {
  const route = there({
    "/settings/imap": { enabled: true, expungeBehavior: "archive" },
    "/settings/pop": { accessWindow: "allMail", disposition: "archive" },
    "/settings/vacation": { enableAutoReply: false, responseSubject: "Old" },
  });
  const imap = await allowed(
    updateAnyImap,
    { expungeBehavior: "deleteForever" },
    route
  );
  assert.ok(imap.result._tag === "Success", JSON.stringify(imap.result));
  assert.equal(imap.result.success.before.expungeBehavior, "archive");
  const pop = await allowed(updateAnyPop, { disposition: "trash" }, route);
  assert.ok(pop.result._tag === "Success", JSON.stringify(pop.result));
  assert.equal(pop.result.success.before.disposition, "archive");
  const away = { enableAutoReply: true, responseSubject: "Away" };
  const vacation = await allowed(updateVacation, away, route);
  assert.ok(vacation.result._tag === "Success");
  assert.equal(vacation.result.success.before.responseSubject, "Old");
  assert.deepEqual(vacation.changes[0]?.body, away);
});

test("turning the vacation reply off runs, and keeps everything else of it", async () => {
  const now = {
    enableAutoReply: true,
    responseBodyPlainText: "Back soon",
    restrictToContacts: true,
  };
  const { changes, result } = await runs(
    turnOffVacation,
    {},
    there({ "/settings/vacation": now })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success.before, now);
  assert.deepEqual(changes[0]?.body, { ...now, enableAutoReply: false });
});

test("a changed label, language, identity and certificate say what they were", async () => {
  const label = await runs(
    updateLabel,
    { id: "Label_7", name: "Bills" },
    there({
      "/labels/Label_7": {
        color: { backgroundColor: "#000000", textColor: "#ffffff" },
        id: "Label_7",
        name: "Receipts",
      },
    })
  );
  assert.ok(label.result._tag === "Success", JSON.stringify(label.result));
  assert.deepEqual(label.result.success.before, {
    background_color: "#000000",
    label_list_visibility: null,
    message_list_visibility: null,
    name: "Receipts",
    text_color: "#ffffff",
  });
  const language = await runs(
    updateLanguage,
    { displayLanguage: "de" },
    there({ "/settings/language": { displayLanguage: "en" } })
  );
  assert.ok(language.result._tag === "Success");
  assert.deepEqual(language.result.success.before, { displayLanguage: "en" });
  const smime = await runs(
    setDefaultSmime,
    { id: "k2", sendAsEmail: "bo@example.com" },
    there({
      "/settings/sendAs/bo%40example.com/smimeInfo": {
        smimeInfo: [{ id: "k1", isDefault: true }, { id: "k2" }],
      },
    })
  );
  assert.ok(smime.result._tag === "Success", JSON.stringify(smime.result));
  assert.equal(smime.result.success.default_before, "k1");
  const was = { emailAddress: "bo@example.com", primaryKeyPairId: "k1" };
  const identity = await runs(
    deleteCseIdentity,
    { emailAddress: "bo@example.com" },
    there({ "/settings/cse/identities/bo%40example.com": was })
  );
  assert.ok(identity.result._tag === "Success");
  assert.deepEqual(identity.result.success.before, was);
});

test("a send-as address says what it was, and which was the default", async () => {
  const own = {
    isPrimary: true,
    replyToAddress: "old@example.com",
    sendAsEmail: "bo@example.com",
  };
  const { changes, result } = await allowed(
    updateSendAs,
    {
      isDefault: true,
      replyToAddress: "cy@example.com",
      sendAsEmail: "bo@example.com",
    },
    ({ method, path }) =>
      method === "GET" && path === `${ME}/settings/sendAs`
        ? {
            sendAs: [own, { isDefault: true, sendAsEmail: "team@example.com" }],
          }
        : own
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success.before, own);
  assert.equal(result.success.default_before, "team@example.com");
  assert.equal(changes.length, 1);
});

const RAW = Buffer.from(
  'From: =?UTF-8?B?QWRhIMOcYmVy?= <ada@example.com>\r\nSubject: =?utf-8?q?Gr=C3=BC=C3=9Fe_an?=\r\n =?utf-8?q?_alle?=\r\nContent-Type: multipart/alternative; boundary="b1"\r\n\r\n--b1\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\nU2Now7ZuZSBUYWdl\r\n--b1--\r\n'
).toString("base64");

test("an imported mail is read out of its bytes for the person", async () => {
  const line = await lineOf(describeImportMessage, { raw: RAW });
  assert.match(line, /from "Ada Über <ada@example\.com>"/u);
  assert.match(line, /subject "Grüße an alle"/u);
  assert.match(line, /text "Schöne Tage"/u);
  assert.match(
    await lineOf(describeImportMessage, { raw: "AAAA" }),
    /from NOBODY.*NO readable text/u
  );
});

test("an imported mail's text is whole to its last letter, whatever its length", async () => {
  for (const text of ["Hello", "Hello!", "Hello!!", "Hello you"]) {
    const body = Buffer.from(text).toString("base64").replaceAll("=", "");
    for (const mail of [
      `Subject: Hi\r\n\r\n${text}`,
      `Subject: Hi\r\nContent-Transfer-Encoding: base64\r\n\r\n${body}`,
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one line after the other.
      const line = await lineOf(describeImportMessage, { raw: b64(mail) });
      assert.ok(line.includes(`text "${text}"`), line);
    }
  }
});

test("putting a mail into Spam is left to the import, which asks", async () => {
  for (const label of ["SPAM", "spam"]) {
    // oxlint-disable-next-line no-await-in-loop -- one call after the other.
    const { failure, sent } = await runs(
      insertMessage,
      { label_ids: ["INBOX", label], raw: "aGk" },
      there({})
    );
    refusesFor(failure, "spam", "gmail::messages::import", label);
    assert.deepEqual(sent, []);
  }
  const { changes, failure } = await allowed(
    importMessage,
    { labels: ["Receipts"], raw: "aGk" },
    there({})
  );
  assert.equal(failure, undefined);
  assert.deepEqual(changes[0]?.body, { labelIds: ["Label_7"], raw: "aGk" });
});

test("a watch takes its labels by name", async () => {
  const { changes, failure } = await allowed(
    startWatch,
    {
      labelFilterBehavior: "exclude",
      labels: ["Receipts"],
      topicName: "projects/demo/topics/mail",
    },
    ({ path }) =>
      path === `${ME}/labels` ? LABELS : { expiration: "1", historyId: "2" }
  );
  assert.equal(failure, undefined);
  assert.deepEqual(changes[0]?.body, {
    labelFilterBehavior: "exclude",
    labelIds: ["Label_7"],
    topicName: "projects/demo/topics/mail",
  });
});

test("a draft that is not what the person read is not sent", async () => {
  const route = there({ "/drafts/r1": draftOf() });
  const input = { ...SENDABLE, id: "r1" };
  const sent = await allowed(sendDraft, input, route);
  assert.equal(sent.failure, undefined);
  assert.equal(sent.changes.length, 1);
  for (const other of [
    { to: ["cy@example.com"] },
    { cc: ["cy@example.com"] },
    { bcc: ["cy@example.com"] },
    { from: null },
    { subject: null },
    { files: ["plan.pdf"] },
    { formatted: true },
    { is_answer: true },
    { links_to: ["pay.example.com"] },
    { other_headers: ["Sender: x"] },
    { pictures: 1 },
    { message_id: "m8" },
    { more_characters: 1 },
    { other_plain_text: true },
    { reply_to: ["cy@example.com"] },
    { starts_with: "Happy" },
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one call after the other.
    const { changes, failure } = await allowed(
      sendDraft,
      { ...input, ...other },
      route
    );
    assert.ok(failure instanceof NotWhatWasApproved, JSON.stringify(other));
    assert.deepEqual(changes, []);
  }
});

const part = (mimeType: string, text: string) => ({
  body: { data: b64(text), size: text.length },
  mimeType,
});
const withParts = (...parts: readonly object[]) => ({
  id: "r1",
  message: {
    id: "m9",
    payload: {
      headers: [{ name: "To", value: 'Team: "A, B" <ab@example.com>, cy' }],
      mimeType: "multipart/mixed",
      parts: parts.map((each) => ({ ...each })),
    },
    threadId: "t9",
  },
});

test("a draft says what an HTML program shows, every file, and whoever cannot be read as an address", async () => {
  const draft = withParts(
    {
      mimeType: "multipart/alternative",
      parts: [
        part("text/plain", "See you"),
        part(
          "text/html",
          "<p>Pay <a href='https://example.com/x'>here</a></p>"
        ),
      ],
    },
    { body: { size: 9 }, filename: "plan.pdf", mimeType: "application/pdf" },
    { body: { size: 9 }, filename: "", mimeType: "text/calendar" }
  );
  const { result } = await runs(
    getDraft,
    { id: "r1" },
    there({ "/drafts/r1": draft })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const { sendable } = result.success;
  assert.ok(sendable !== null);
  assert.equal(sendable.starts_with, "Pay here (https://example.com/x)");
  assert.equal(sendable.other_plain_text, true);
  assert.deepEqual(sendable.files, [
    "plan.pdf (9 bytes)",
    "text/calendar (9 bytes)",
  ]);
  assert.equal(sendable.to.length, 2);
  assert.equal(sendable.to[1], "cy");
  assert.match(
    await lineOf(describeSendDraft, { ...sendable, id: "r1" }),
    /OTHER.* with "plan\.pdf \(9 bytes\)", "text\/calendar \(9 bytes\)"/u
  );
});

test("a draft whose text Gmail leaves out is neither sent nor replaced", async () => {
  const route = there({
    "/drafts/r1": withParts({
      body: { attachmentId: "a1", size: 90_000 },
      mimeType: "text/html",
    }),
  });
  const read = await runs(getDraft, { id: "r1" }, route);
  assert.ok(read.result._tag === "Success");
  assert.equal(read.result.success.sendable, null);
  const replaced = await runs(updateDraft, { body: "New", id: "r1" }, route);
  assert.ok(replaced.failure instanceof NotHandedBack);
  assert.deepEqual(replaced.changes, []);
});

test("a field a write does not take is refused by its name", async () => {
  const route = there({ "/labels/Label_7": { name: "Receipts" } });
  const { changes, failure } = await runs(
    untyped(updateLabel),
    { colour: "red", id: "Label_7", name: "Bills" },
    route
  );
  assert.ok(failure instanceof FieldNotTaken, String(failure));
  assert.deepEqual(failure.fields, ["colour"]);
  assert.deepEqual(changes, []);
});

const KEPT = "https://keys.example.com";
const keys =
  (now = "k0"): Route =>
  ({ method, path }) => {
    if (path.includes("/keypairs/")) {
      return { privateKeyMetadata: [{ kaclsKeyMetadata: { kaclsUri: KEPT } }] };
    }
    return {
      emailAddress: "bo@example.com",
      primaryKeyPairId: method === "GET" ? now : "k1",
    };
  };

test("an address is pointed at a key pair once approved, and only when the keys are kept where the person read", async () => {
  const input = {
    emailAddress: "bo@example.com",
    kept_at: [KEPT],
    primaryKeyPairId: "k1",
  };
  const made = await allowed(createCseIdentity, input, keys());
  assert.equal(made.failure, undefined);
  assert.deepEqual(made.changes[0]?.body, {
    emailAddress: "bo@example.com",
    primaryKeyPairId: "k1",
  });
  assert.equal(
    await lineOf(describeCreateCseIdentity, input),
    'Have "bo@example.com" sign and encrypt with the key pair "k1", kept at "https://keys.example.com". Whoever holds the key can read that mail. Google shows its certificate to the whole organization. As default account'
  );
  const moved = await allowed(
    updateCseIdentity,
    { ...input, key_pairs_now: ["k0"] },
    keys()
  );
  assert.ok(moved.result._tag === "Success", JSON.stringify(moved.result));
  assert.equal(moved.result.success.before.primaryKeyPairId, "k0");
  const elsewhere = await allowed(
    createCseIdentity,
    { ...input, kept_at: ["https://other.example.com"] },
    keys()
  );
  const others = await allowed(
    updateCseIdentity,
    { ...input, key_pairs_now: ["k0"] },
    keys("k7")
  );
  for (const { changes, failure } of [elsewhere, others]) {
    assert.ok(failure instanceof NotWhatWasApproved);
    assert.deepEqual(changes, []);
  }
});

const AT = "2026-12-26T08:00:00+01:00";

test("a send time is an ISO time and nothing else, and the line says it as the worker read it", async () => {
  const mail = { ...SENDABLE, account: "work", id: "r1" };
  assert.match(
    await lineOf(describeCreateScheduled, { ...mail, send_at: AT }),
    / AT Sat 26 Dec 2026, 08:00 \+01:00/u
  );
  for (const send_at of [
    "26 Dec 2026 08:00 (or never, only after you say yes again) +01:00",
    "26 Dec 2027 08:00 (2026-12-26T08:00) +01:00",
    `\u202E${AT}`,
    `${AT} `,
    "2026-12-26T08:00:00",
    "2026-02-31T08:00:00+01:00",
    "2026-12-26T24:00:00+01:00",
    "2026-12-26T08:00:00+15:00",
    "2026-12-26T08:00:00+01:75",
    "2026-12-26 08:00:00+01:00",
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one time after the other.
    const line = await lineOf(describeCreateScheduled, { ...mail, send_at });
    assert.match(line, /^This will be REFUSED/u, send_at);
    assert.ok(!line.includes(send_at), line);
    // oxlint-disable-next-line no-await-in-loop -- one time after the other.
    const { failure, sent } = await runs(
      createScheduled,
      { ...mail, send_at },
      there({})
    );
    assert.equal(failure?._tag, "CallFailed", send_at);
    assert.deepEqual(sent, []);
  }
});

test("a line says so when the call is refused whatever is answered", async () => {
  const many = Array.from({ length: 6 }, (_, at) => `m${at}`);
  for (const input of [
    {},
    { message_ids: ["m1"] },
    { message_ids: [], senders: ["ada@example.com"] },
    { message_ids: ["m1"], senders: [] },
    { message_ids: ["m1", "m1"], senders: ["ada@example.com"] },
    { message_ids: many, senders: ["ada@example.com"] },
    { thread_ids: Array.from({ length: 101 }, (_, at) => `t${at}`) },
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one line after the other.
    const line = await lineOf(describeReportSpam, input);
    assert.match(line, /^This will be REFUSED/u, JSON.stringify(input));
  }
  assert.match(
    await lineOf(describeSendDraft, { ...SENDABLE, id: "r1", to: [] }),
    /^This will be refused: the mail goes to nobody$/u
  );
});

test("whom a filter or an imported mail names is never cut: what does not fit is refused", async () => {
  const people = Array.from(
    { length: 12 },
    (_, at) => `person${at}@example.com`
  );
  const filter = { forward: "cy@example.com", from: people.join(" OR ") };
  assert.match(await lineOf(describeCreateAnyFilter, filter), /refused/u);
  const added = await runs(createAnyFilter, filter, there({}));
  assert.equal(added.failure?._tag, "CallFailed");
  const mail = { raw: b64(`To: ${people.join(", ")}\r\n\r\nHi`) };
  assert.match(await lineOf(describeImportMessage, mail), /refused/u);
  const put = await runs(importMessage, mail, there({}));
  assert.equal(put.failure?._tag, "CallFailed");
  assert.deepEqual([...added.sent, ...put.sent], []);
});

test("a conversation Gmail gives without its messages is not changed", async () => {
  const { changes, failure } = await runs(
    modifyThreads,
    { archive: true, ids: ["t1"] },
    () => ({ id: "t1" })
  );
  assert.equal(failure?._tag, "UnexpectedAnswer");
  assert.deepEqual(changes, []);
});

test("a filter's comparison without a size is refused, since the line could not say it", async () => {
  const input = {
    forward: "cy@example.com",
    from: "ada",
    size_comparison: "larger" as const,
  };
  const { changes, failure } = await allowed(
    untyped(createAnyFilter),
    input,
    there({})
  );
  assert.ok(failure !== undefined);
  assert.deepEqual(changes, []);
  assert.match(
    await lineOf(describeCreateAnyFilter, input),
    /REFUSED.*size_comparison needs size/u
  );
});
