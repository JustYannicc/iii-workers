// Where each function whose path is a template sends its request, as connect fills the template:
// the exact method, path and query, through connect's stand-in, the follow-up requests included.
import assert from "node:assert/strict";

import { wentTo, withConnect } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import { Layer } from "effect";
import type { Effect } from "effect";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import {
  createAnyFilter,
  createDraft,
  createScheduled,
  deleteCseIdentity,
  deleteDraft,
  deleteFilter,
  deleteLabel,
  deleteSmime,
  disableCseKeyPair,
  enableCseKeyPair,
  getAttachment,
  getAutoForwarding,
  getCseIdentity,
  getCseKeyPair,
  getDraft,
  getForwardingAddress,
  getImap,
  getLanguage,
  getMessage,
  getOriginal,
  getPop,
  getSendAs,
  getSmime,
  getVacation,
  howToUnsubscribe,
  importMessage,
  insertMessage,
  insertSmime,
  listDrafts,
  listForwardingAddresses,
  listLabels,
  listSmime,
  modifyMessages,
  modifyThreads,
  obliterateCseKeyPair,
  readMessage,
  readThread,
  searchMessages,
  setDefaultSmime,
  unblockSender,
  updateCseIdentity,
  updateAnyDraft,
  updateDraft,
  updateImap,
  updateLabel,
  updateLanguage,
  updatePop,
  updateSendAs,
  updateVacation,
} from "../src/contracts.ts";
import { SENDABLE } from "./drafts-there.ts";
import { FROM_HARNESS, gated, once } from "./gate.ts";
import { served, standIn } from "./served.ts";

const ME = "/gmail/v1/users/me";
// An address with the characters an address may hold that a path must escape.
const EMAIL = "a.b+c@example.com";
// A key Google makes (KeyInPath): anything but a slash, a space, ?, #, % and a dot segment.
const KEY = "k+1=@x:y";
// An id Gmail answers with, which the worker puts in a later path as it came.
const GIVEN = "a b/c+d@e";
// A message over 5 MiB once encoded, which goes to Gmail's upload endpoint.
const LARGE = "x".repeat(4_200_000);

const message = {
  id: GIVEN,
  payload: {
    headers: [{ name: "From", value: "Ada <ada@example.com>" }],
    mimeType: "multipart/mixed",
    parts: [
      { body: { data: "aGk" }, mimeType: "text/plain" },
      {
        body: { attachmentId: GIVEN },
        filename: "Q3 plan/draft.pdf",
        mimeType: "application/pdf",
      },
    ],
  },
  // The same as it is written, which a change of a draft is made from.
  raw: Buffer.from(
    'From: Ada <ada@example.com>\r\nContent-Type: multipart/mixed; boundary="b"\r\n\r\n--b\r\n\r\nhi\r\n--b\r\nContent-Type: application/pdf; name="a.pdf"\r\n\r\nx\r\n--b--\r\n'
  ).toString("base64url"),
  threadId: "t1",
};

/** Gmail's answer to a list a function reads before its next request; null for any other path. */
const listAt = (path: string) => {
  switch (path) {
    case `${ME}/drafts`: {
      return { drafts: [{ id: GIVEN, message: { id: "m1", threadId: "t1" } }] };
    }
    case `${ME}/labels`: {
      return { labels: [{ id: GIVEN, name: "Q3 plan/draft" }] };
    }
    case `${ME}/messages`: {
      return { messages: [{ id: GIVEN, threadId: "t1" }] };
    }
    case `${ME}/settings/filters`: {
      return {
        filter: [
          {
            action: { addLabelIds: ["SPAM"], removeLabelIds: ["INBOX"] },
            criteria: { from: EMAIL },
            id: GIVEN,
          },
        ],
      };
    }
    case `${ME}/settings/sendAs`: {
      return { sendAs: [] };
    }
    default: {
      return null;
    }
  }
};

/** Gmail's answer to each request, enough for every follow-up request to be made. */
const NO_REPLY = {
  enableAutoReply: false,
  restrictToContacts: true,
  restrictToDomain: false,
};
const gmail = (sent: Sent): Answer => {
  if (sent.path.endsWith("/settings/vacation")) {
    return { body: NO_REPLY, status: 200 };
  }
  const list = sent.method === "GET" ? listAt(sent.path) : null;
  if (list !== null) {
    return { body: list, status: 200 };
  }
  if (sent.path.startsWith(`${ME}/settings/sendAs/`)) {
    return { body: { isPrimary: true, sendAsEmail: EMAIL }, status: 200 };
  }
  if (sent.path.includes("/attachments/")) {
    return { body: { data: "aGk" }, status: 200 };
  }
  // A message, a draft, a conversation and a label at once.
  return {
    body: {
      ...message,
      action: { removeLabelIds: ["INBOX"] },
      emailAddress: EMAIL,
      message,
      messages: [message],
      name: "Q3 plan/draft",
      raw: "aGk",
    },
    status: 200,
  };
};

const compose = { body: "Hi", subject: "Q3 plan/draft", to: [EMAIL] };

const all = Layer.mergeAll(served, gated);
const stand = () => ({ ...standIn(), ...FROM_HARNESS });

type Case = readonly [
  name: string,
  effect: Effect.Effect<unknown, unknown, IIIWorker>,
  expected: readonly string[],
];

const cases: readonly Case[] = [
  [
    "getting a message",
    call(getMessage, { account: "work", id: "m_1-a" }),
    ["GET /gmail/v1/users/me/messages/m_1-a?format=metadata"],
  ],
  [
    "reading a message",
    call(readMessage, { account: "work", id: "m_1-a" }),
    ["GET /gmail/v1/users/me/messages/m_1-a?format=full"],
  ],
  [
    "getting a message's original",
    call(getOriginal, { account: "work", id: "m_1-a" }),
    ["GET /gmail/v1/users/me/messages/m_1-a?format=raw"],
  ],
  [
    "searching, then getting each message found",
    call(searchMessages, { account: "work", query: "from:a.b+c@example.com" }),
    [
      "GET /gmail/v1/users/me/messages?maxResults=20&q=from%3Aa.b%2Bc%40example.com",
      "GET /gmail/v1/users/me/messages/a%20b%2Fc%2Bd%40e?format=metadata",
    ],
  ],
  [
    "reading a conversation",
    call(readThread, { account: "work", id: "t_1-a" }),
    ["GET /gmail/v1/users/me/threads/t_1-a?format=full"],
  ],
  [
    "getting an attachment",
    call(getAttachment, {
      account: "work",
      attachment_id: "ANGj_dJ-8",
      message_id: "m_1-a",
      mime_type: "text/plain",
    }),
    ["GET /gmail/v1/users/me/messages/m_1-a/attachments/ANGj_dJ-8"],
  ],
  [
    "listing drafts, then getting each",
    call(listDrafts, { account: "work" }),
    [
      "GET /gmail/v1/users/me/drafts?maxResults=20",
      "GET /gmail/v1/users/me/drafts/a%20b%2Fc%2Bd%40e?format=metadata",
    ],
  ],
  [
    "getting a draft",
    call(getDraft, { account: "work", id: "r_1-a" }),
    ["GET /gmail/v1/users/me/drafts/r_1-a?format=full"],
  ],
  [
    "taking a file out of a draft",
    once(updateAnyDraft, {
      account: "work",
      attachments: [],
      files_gone: ["Q3 plan/draft.pdf"],
      id: "r_1-a",
      message_id: GIVEN,
      pictures_gone: [],
      subject_now: null,
    }),
    [
      "GET /gmail/v1/users/me/drafts/r_1-a?format=full",
      "GET /gmail/v1/users/me/drafts/r_1-a?format=raw",
      "GET /gmail/v1/users/me/drafts/r_1-a?format=minimal",
      "PUT /gmail/v1/users/me/drafts/r_1-a",
    ],
  ],
  [
    "deleting a draft",
    once(deleteDraft, {
      account: "work",
      bcc: [],
      cc: [],
      id: "r_1-a",
      message_id: GIVEN,
      snippet: "",
      subject: null,
      to: [],
    }),
    [
      "GET /gmail/v1/users/me/drafts/r_1-a?format=metadata",
      "DELETE /gmail/v1/users/me/drafts/r_1-a",
    ],
  ],
  [
    "replacing a draft",
    call(updateDraft, { ...compose, account: "work", id: "r_1-a" }),
    [
      "GET /gmail/v1/users/me/drafts/r_1-a?format=full",
      "GET /gmail/v1/users/me/drafts/r_1-a?format=raw",
      "GET /gmail/v1/users/me/drafts/r_1-a?format=minimal",
      "PUT /gmail/v1/users/me/drafts/r_1-a",
    ],
  ],
  [
    "replacing a draft with a large message",
    call(updateDraft, {
      ...compose,
      account: "work",
      body: LARGE,
      id: "r_1-a",
    }),
    [
      "GET /gmail/v1/users/me/drafts/r_1-a?format=full",
      "GET /gmail/v1/users/me/drafts/r_1-a?format=raw",
      "GET /gmail/v1/users/me/drafts/r_1-a?format=minimal",
      "PUT /upload/gmail/v1/users/me/drafts/r_1-a?uploadType=multipart",
    ],
  ],
  [
    "a draft replying to a message",
    call(createDraft, {
      account: "work",
      body: "Hi",
      reply_to_message_id: "m_1-a",
    }),
    [
      "GET /gmail/v1/users/me/settings/sendAs",
      "GET /gmail/v1/users/me/messages/m_1-a?format=metadata",
      "POST /gmail/v1/users/me/drafts",
    ],
  ],
  [
    "a draft forwarding a message, its file fetched again",
    call(createDraft, {
      account: "work",
      forward_message_id: "m_1-a",
      to: [EMAIL],
    }),
    [
      "GET /gmail/v1/users/me/messages/m_1-a?format=full",
      "GET /gmail/v1/users/me/messages/a%20b%2Fc%2Bd%40e/attachments/a%20b%2Fc%2Bd%40e",
      "POST /gmail/v1/users/me/drafts",
    ],
  ],
  [
    "scheduling a draft",
    once(createScheduled, {
      ...SENDABLE,
      account: "work",
      id: "r_1-a",
      send_at: "2099-12-24T08:00:00+01:00",
    }),
    ["GET /gmail/v1/users/me/drafts/r_1-a?format=full"],
  ],
  [
    "listing labels with counts, one label at a time",
    call(listLabels, { account: "work", counts: true }),
    [
      "GET /gmail/v1/users/me/labels",
      "GET /gmail/v1/users/me/labels/a%20b%2Fc%2Bd%40e",
    ],
  ],
  [
    "changing a label",
    call(updateLabel, {
      account: "work",
      id: "Label_1",
      name: "Q3 plan/draft",
    }),
    [
      "GET /gmail/v1/users/me/labels/Label_1",
      "PATCH /gmail/v1/users/me/labels/Label_1",
    ],
  ],
  [
    "deleting a label",
    once(deleteLabel, {
      account: "work",
      id: "Label_1",
      name: "Q3 plan/draft",
    }),
    [
      "GET /gmail/v1/users/me/labels/Label_1",
      "DELETE /gmail/v1/users/me/labels/Label_1",
    ],
  ],
  [
    "deleting a filter",
    call(deleteFilter, { account: "work", id: "f_1-a" }),
    [
      "GET /gmail/v1/users/me/settings/filters/f_1-a",
      "DELETE /gmail/v1/users/me/settings/filters/f_1-a",
    ],
  ],
  [
    "unblocking a sender, its block filter deleted",
    call(unblockSender, { account: "work", address: EMAIL }),
    [
      "GET /gmail/v1/users/me/settings/filters",
      "DELETE /gmail/v1/users/me/settings/filters/a%20b%2Fc%2Bd%40e",
    ],
  ],
  [
    "how to unsubscribe",
    call(howToUnsubscribe, { account: "work", message_id: "m_1-a" }),
    ["GET /gmail/v1/users/me/messages/m_1-a?format=metadata"],
  ],
  [
    "adding a filter that forwards",
    once(createAnyFilter, { account: "work", forward: EMAIL, from: "ada" }),
    ["POST /gmail/v1/users/me/settings/filters"],
  ],
  [
    "importing a message",
    once(importMessage, {
      account: "work",
      internal_date_source: "dateHeader",
      never_mark_spam: true,
      raw: "aGk",
    }),
    [
      "POST /gmail/v1/users/me/messages/import?internalDateSource=dateHeader&neverMarkSpam=true",
    ],
  ],
  [
    "inserting a large message",
    call(insertMessage, {
      account: "work",
      raw: Buffer.from(LARGE).toString("base64"),
    }),
    ["POST /upload/gmail/v1/users/me/messages?uploadType=multipart"],
  ],
  [
    "inserting a message",
    call(insertMessage, { account: "work", raw: "aGk" }),
    ["POST /gmail/v1/users/me/messages"],
  ],
  [
    "changing messages' labels",
    call(modifyMessages, { account: "work", ids: ["m_1-a"], starred: true }),
    [
      "GET /gmail/v1/users/me/messages/m_1-a?format=minimal",
      "POST /gmail/v1/users/me/messages/batchModify",
    ],
  ],
  [
    "changing a conversation's labels",
    call(modifyThreads, { account: "work", ids: ["t_1-a"], starred: true }),
    [
      "GET /gmail/v1/users/me/threads/t_1-a?format=minimal",
      "POST /gmail/v1/users/me/messages/batchModify",
    ],
  ],
  [
    "trashing a message",
    call(modifyMessages, { account: "work", ids: ["m_1-a"], trash: true }),
    [
      "GET /gmail/v1/users/me/messages/m_1-a?format=minimal",
      "POST /gmail/v1/users/me/messages/batchModify",
      "GET /gmail/v1/users/me/messages/m_1-a?format=minimal",
    ],
  ],
  [
    "taking a conversation out of the trash",
    call(modifyThreads, { account: "work", ids: ["t_1-a"], trash: false }),
    [
      "GET /gmail/v1/users/me/threads/t_1-a?format=minimal",
      "POST /gmail/v1/users/me/messages/batchModify",
      "GET /gmail/v1/users/me/threads/t_1-a?format=minimal",
    ],
  ],
  [
    "reading auto-forwarding",
    call(getAutoForwarding, { account: "work" }),
    ["GET /gmail/v1/users/me/settings/autoForwarding"],
  ],
  [
    "reading IMAP",
    call(getImap, { account: "work" }),
    ["GET /gmail/v1/users/me/settings/imap"],
  ],
  [
    "changing IMAP",
    call(updateImap, {
      account: "work",
      autoExpunge: true,
      enabled: true,
      expungeBehavior: "archive",
      maxFolderSize: 0,
    }),
    [
      "GET /gmail/v1/users/me/settings/imap",
      "PUT /gmail/v1/users/me/settings/imap",
    ],
  ],
  [
    "reading POP",
    call(getPop, { account: "work" }),
    ["GET /gmail/v1/users/me/settings/pop"],
  ],
  [
    "changing POP",
    call(updatePop, {
      accessWindow: "allMail",
      account: "work",
      disposition: "archive",
    }),
    [
      "GET /gmail/v1/users/me/settings/pop",
      "PUT /gmail/v1/users/me/settings/pop",
    ],
  ],
  [
    "reading the language",
    call(getLanguage, { account: "work" }),
    ["GET /gmail/v1/users/me/settings/language"],
  ],
  [
    "changing the language",
    call(updateLanguage, { account: "work", displayLanguage: "en-GB" }),
    [
      "GET /gmail/v1/users/me/settings/language",
      "PUT /gmail/v1/users/me/settings/language",
    ],
  ],
  [
    "reading the vacation reply",
    call(getVacation, { account: "work" }),
    ["GET /gmail/v1/users/me/settings/vacation"],
  ],
  [
    "changing the vacation reply",
    once(updateVacation, {
      account: "work",
      enableAutoReply: false,
      now: NO_REPLY,
    }),
    [
      "GET /gmail/v1/users/me/settings/vacation",
      "PUT /gmail/v1/users/me/settings/vacation",
    ],
  ],
  [
    "listing forwarding addresses",
    call(listForwardingAddresses, { account: "work" }),
    ["GET /gmail/v1/users/me/settings/forwardingAddresses"],
  ],
  [
    "getting a forwarding address",
    call(getForwardingAddress, { account: "work", forwardingEmail: EMAIL }),
    [
      "GET /gmail/v1/users/me/settings/forwardingAddresses/a.b%2Bc%40example.com",
    ],
  ],
  [
    "getting a send-as address",
    call(getSendAs, { account: "work", sendAsEmail: EMAIL }),
    ["GET /gmail/v1/users/me/settings/sendAs/a.b%2Bc%40example.com"],
  ],
  [
    "changing the account's own send-as address, read first",
    once(updateSendAs, {
      account: "work",
      displayName: "Ada",
      sendAsEmail: EMAIL,
    }),
    [
      "GET /gmail/v1/users/me/settings/sendAs/a.b%2Bc%40example.com",
      "PATCH /gmail/v1/users/me/settings/sendAs/a.b%2Bc%40example.com",
    ],
  ],
  [
    "listing S/MIME certificates",
    call(listSmime, { account: "work", sendAsEmail: EMAIL }),
    ["GET /gmail/v1/users/me/settings/sendAs/a.b%2Bc%40example.com/smimeInfo"],
  ],
  [
    "getting an S/MIME certificate",
    call(getSmime, { account: "work", id: KEY, sendAsEmail: EMAIL }),
    [
      "GET /gmail/v1/users/me/settings/sendAs/a.b%2Bc%40example.com/smimeInfo/k%2B1%3D%40x%3Ay",
    ],
  ],
  [
    "adding an S/MIME certificate",
    call(insertSmime, {
      account: "work",
      key_has_password: true,
      sendAsEmail: EMAIL,
    }),
    ["POST /gmail/v1/users/me/settings/sendAs/a.b%2Bc%40example.com/smimeInfo"],
  ],
  [
    "deleting an S/MIME certificate",
    once(deleteSmime, {
      account: "work",
      expiration: null,
      id: KEY,
      isDefault: false,
      issuerCn: null,
      sendAsEmail: EMAIL,
    }),
    [
      "GET /gmail/v1/users/me/settings/sendAs/a.b%2Bc%40example.com/smimeInfo/k%2B1%3D%40x%3Ay",
      "DELETE /gmail/v1/users/me/settings/sendAs/a.b%2Bc%40example.com/smimeInfo/k%2B1%3D%40x%3Ay",
    ],
  ],
  [
    "making an S/MIME certificate the default",
    call(setDefaultSmime, { account: "work", id: KEY, sendAsEmail: EMAIL }),
    [
      "GET /gmail/v1/users/me/settings/sendAs/a.b%2Bc%40example.com/smimeInfo",
      "POST /gmail/v1/users/me/settings/sendAs/a.b%2Bc%40example.com/smimeInfo/k%2B1%3D%40x%3Ay/setDefault",
    ],
  ],
  [
    "getting a client-side encryption identity",
    call(getCseIdentity, { account: "work", emailAddress: EMAIL }),
    ["GET /gmail/v1/users/me/settings/cse/identities/a.b%2Bc%40example.com"],
  ],
  [
    "changing a client-side encryption identity",
    once(updateCseIdentity, {
      account: "work",
      emailAddress: EMAIL,
      kept_at: ["unknown"],
      key_pairs_now: [],
      primaryKeyPairId: KEY,
    }),
    [
      "GET /gmail/v1/users/me/settings/cse/keypairs/k%2B1%3D%40x%3Ay",
      "GET /gmail/v1/users/me/settings/cse/identities/a.b%2Bc%40example.com",
      "PATCH /gmail/v1/users/me/settings/cse/identities/a.b%2Bc%40example.com",
    ],
  ],
  [
    "deleting a client-side encryption identity",
    call(deleteCseIdentity, { account: "work", emailAddress: EMAIL }),
    [
      "GET /gmail/v1/users/me/settings/cse/identities/a.b%2Bc%40example.com",
      "DELETE /gmail/v1/users/me/settings/cse/identities/a.b%2Bc%40example.com",
    ],
  ],
  [
    "getting a key pair",
    call(getCseKeyPair, { account: "work", keyPairId: KEY }),
    ["GET /gmail/v1/users/me/settings/cse/keypairs/k%2B1%3D%40x%3Ay"],
  ],
  [
    "enabling a key pair",
    call(enableCseKeyPair, { account: "work", keyPairId: KEY }),
    ["POST /gmail/v1/users/me/settings/cse/keypairs/k%2B1%3D%40x%3Ay:enable"],
  ],
  [
    "disabling a key pair",
    call(disableCseKeyPair, { account: "work", keyPairId: KEY }),
    ["POST /gmail/v1/users/me/settings/cse/keypairs/k%2B1%3D%40x%3Ay:disable"],
  ],
  [
    "obliterating a key pair",
    once(obliterateCseKeyPair, {
      account: "work",
      keyPairId: KEY,
      subjectEmailAddresses: [],
    }),
    [
      "GET /gmail/v1/users/me/settings/cse/keypairs/k%2B1%3D%40x%3Ay",
      "POST /gmail/v1/users/me/settings/cse/keypairs/k%2B1%3D%40x%3Ay:obliterate",
    ],
  ],
];

for (const [name, effect, expected] of cases) {
  test(`${name} sends ${expected.join(", ")}`, async () => {
    const { run, sent } = withConnect(all, gmail, stand());
    await run(effect);
    assert.deepEqual(sent.map(wentTo), expected);
  });
}

test("an S/MIME upload names only inputs connect has declared for its path", async () => {
  const { run } = withConnect(all, gmail, stand());
  const result = await run(
    call(insertSmime, {
      account: "work",
      key_has_password: true,
      sendAsEmail: EMAIL,
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
});
