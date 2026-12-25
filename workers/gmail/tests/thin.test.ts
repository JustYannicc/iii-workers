// The thin functions (settings, send-as and S/MIME, client-side encryption, labels, the mailbox,
// drafts read and replaced): what each asks Gmail, and that an id never escapes its path.
import assert from "node:assert/strict";

import { call } from "iii-effect";
import { test } from "vitest";

import {
  createCseKeyPair,
  createLabel,
  deleteLabel,
  DraftNotFound,
  enableCseKeyPair,
  getCseKeyPair,
  getCseIdentity,
  getDraft,
  getForwardingAddress,
  getProfile,
  getSmime,
  getVacation,
  importMessage,
  insertMessage,
  insertSmime,
  listHistory,
  listSendAs,
  listThreads,
  obliterateCseKeyPair,
  startWatch,
  stopWatch,
  TooLarge,
  updateDraft,
  updateImap,
  updateLabel,
  updateSendAs,
  updateVacation,
} from "../src/contracts.ts";
import { service, SMIME_PATH } from "../src/service.ts";
import { once } from "./gate.ts";
import { b64, gmail, ok, refused } from "./harness.ts";

const ME = "/gmail/v1/users/me";

test("a setting is read as Gmail keeps it, and changed with a PUT of the fields given", async () => {
  const { run, sent } = gmail((request) =>
    request.method === "GET"
      ? ok({ enableAutoReply: false, responseSubject: "Away" })
      : ok({ enabled: true, maxFolderSize: 1000 })
  );
  const read = await run(call(getVacation, { account: "work" }));
  assert.ok(read._tag === "Success");
  assert.deepEqual(read.success, {
    enableAutoReply: false,
    responseSubject: "Away",
  });
  const changed = await run(
    call(updateImap, {
      autoExpunge: false,
      enabled: true,
      expungeBehavior: "archive",
      maxFolderSize: 1000,
    })
  );
  assert.ok(changed._tag === "Success");
  assert.deepEqual(
    sent.map((each) => [each.method, each.path, each.body]),
    [
      ["GET", `${ME}/settings/vacation`, undefined],
      ["GET", `${ME}/settings/imap`, undefined],
      [
        "PUT",
        `${ME}/settings/imap`,
        {
          autoExpunge: false,
          enabled: true,
          expungeBehavior: "archive",
          maxFolderSize: 1000,
        },
      ],
    ]
  );
});

test("the vacation responder takes its times as text, as Gmail does", async () => {
  const { run, sent } = gmail(() => ok({ enableAutoReply: true }));
  await run(
    once(updateVacation, {
      account: "work",
      enableAutoReply: true,
      endTime: "1767225600000",
      responseBodyPlainText: "Back in January.",
    })
  );
  assert.deepEqual(sent[1]?.body, {
    enableAutoReply: true,
    endTime: "1767225600000",
    responseBodyPlainText: "Back in January.",
  });
});

test("addresses and ids in a path are escaped, and . or .. never reach it", async () => {
  const { run, sent } = gmail(() =>
    ok({ forwardingEmail: "ada+x@example.com" })
  );
  await run(
    call(getForwardingAddress, { forwardingEmail: "ada+x@example.com" })
  );
  assert.equal(
    sent[0]?.path,
    `${ME}/settings/forwardingAddresses/ada%2Bx%40example.com`
  );
  const refusedAll = await Promise.all([
    run(call(getForwardingAddress, { forwardingEmail: "../../labels" })),
    run(call(getSmime, { id: "..", sendAsEmail: "ada@example.com" })),
    run(call(getSmime, { id: "a/b", sendAsEmail: "ada@example.com" })),
    run(call(enableCseKeyPair, { keyPairId: "." })),
    run(call(getCseIdentity, { emailAddress: "ada@example.com/../x" })),
  ]);
  assert.deepEqual(
    refusedAll.map((each) => each._tag),
    ["Failure", "Failure", "Failure", "Failure", "Failure"]
  );
  assert.equal(sent.length, 1);
});

test("send-as: listed, the account's own address changed by PATCH, an alias refused", async () => {
  const { run, sent } = gmail((request) => {
    if (request.method === "PATCH") {
      return ok({ sendAsEmail: "bo@example.com", signature: "<b>Bo</b>" });
    }
    if (request.path.endsWith("/sendAs")) {
      return ok({
        sendAs: [{ isPrimary: true, sendAsEmail: "bo@example.com" }],
      });
    }
    return request.path.endsWith("bo%40example.com")
      ? ok({ isPrimary: true, sendAsEmail: "bo@example.com" })
      : ok({ sendAsEmail: "team@example.com", verificationStatus: "accepted" });
  });
  const listed = await run(call(listSendAs, {}));
  assert.ok(listed._tag === "Success");
  assert.equal(listed.success.sendAs[0]?.sendAsEmail, "bo@example.com");
  const changed = await run(
    once(updateSendAs, {
      sendAsEmail: "bo@example.com",
      signature: "<b>Bo</b>",
    })
  );
  assert.ok(changed._tag === "Success");
  assert.deepEqual(
    [sent.at(-1)?.method, sent.at(-1)?.path, sent.at(-1)?.body],
    [
      "PATCH",
      `${ME}/settings/sendAs/bo%40example.com`,
      { signature: "<b>Bo</b>" },
    ]
  );
  const before = sent.length;
  const alias = await run(
    once(updateSendAs, { displayName: "Team", sendAsEmail: "team@example.com" })
  );
  assert.ok(alias._tag === "Failure" && alias.failure._tag === "NotOffered");
  assert.equal(sent.length, before + 1, "only the read, no PATCH");
});

test("an S/MIME key goes in from what the person gave connect, and never comes back out", async () => {
  const { run, sent } = gmail(() =>
    ok({
      encryptedKeyPassword: "pw",
      id: "c1",
      isDefault: false,
      pkcs12: "AAAA",
    })
  );
  const result = await run(
    call(insertSmime, { key_has_password: true, sendAsEmail: "bo@example.com" })
  );
  // The worker names connect's inputs; connect puts in the file and password the person gave.
  assert.deepEqual(sent[0]?.body, {
    encryptedKeyPassword: { $input: "smime-key-password" },
    pkcs12: { $input: "smime-pkcs12" },
  });
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { id: "c1", isDefault: false });
  await run(call(insertSmime, { sendAsEmail: "bo@example.com" }));
  assert.deepEqual(sent[1]?.body, { pkcs12: { $input: "smime-pkcs12" } });
  // Both are declared for that path only, and each is used once.
  assert.deepEqual(
    service.service.api.inputs?.map((input) => ({
      name: input.name,
      once: input.once,
      fills: input.fills,
    })),
    [
      {
        fills: [
          {
            doing: "add an S/MIME certificate to Gmail",
            path: SMIME_PATH,
            pointers: ["/pkcs12"],
          },
        ],
        name: "smime-pkcs12",
        once: true,
      },
      {
        fills: [
          {
            doing: "add a password-protected S/MIME certificate to Gmail",
            path: SMIME_PATH,
            pointers: ["/encryptedKeyPassword"],
          },
        ],
        name: "smime-key-password",
        once: true,
      },
    ]
  );
});

test("client-side encryption key pairs: uploaded, turned on by :enable, obliterated", async () => {
  const pair = {
    enablementState: "enabled",
    keyPairId: "k1",
    privateKeyMetadata: [
      {
        kaclsKeyMetadata: {
          kaclsData: "wrapped",
          kaclsUri: "https://kacls.example.com",
        },
      },
    ],
  };
  const { run, sent } = gmail((request) =>
    request.path.endsWith(":obliterate") ? ok({}) : ok(pair)
  );
  const made = await run(
    call(createCseKeyPair, {
      pkcs7: "-----BEGIN PKCS7-----",
      privateKeyMetadata: [
        {
          kaclsKeyMetadata: {
            kaclsData: "d",
            kaclsUri: "https://kacls.example.com",
          },
        },
      ],
    })
  );
  // The wrapped private key goes to Google and never comes back in an answer.
  assert.match(JSON.stringify(sent[0]?.body), /"kaclsData":"d"/u);
  assert.ok(made._tag === "Success");
  assert.deepEqual(made.success.privateKeyMetadata, [
    { kaclsKeyMetadata: { kaclsUri: "https://kacls.example.com" } },
  ]);
  const read = await run(call(getCseKeyPair, { keyPairId: "k1" }));
  assert.ok(read._tag === "Success");
  assert.doesNotMatch(JSON.stringify(read.success), /kaclsData|wrapped/u);
  // Before that, connect blanks it in every answer about key pairs: it never leaves connect.
  assert.deepEqual(service.service.api.withhold, [
    { fields: ["kaclsData"], path: "/gmail/v1/users/*/settings/cse/keypairs" },
  ]);
  await run(call(enableCseKeyPair, { keyPairId: "k1" }));
  const gone = await run(call(obliterateCseKeyPair, { keyPairId: "k1" }));
  assert.deepEqual(
    sent.map((each) => [each.method, each.path]),
    [
      ["POST", `${ME}/settings/cse/keypairs`],
      ["GET", `${ME}/settings/cse/keypairs/k1`],
      ["POST", `${ME}/settings/cse/keypairs/k1:enable`],
      ["POST", `${ME}/settings/cse/keypairs/k1:obliterate`],
    ]
  );
  assert.ok(gone._tag === "Success");
  assert.deepEqual(gone.success, { keyPairId: "k1" });
});

test("a label is made, changed and deleted in Gmail's own names", async () => {
  const { run, sent } = gmail((request) =>
    request.method === "DELETE"
      ? { body: null, status: 204 }
      : ok({ id: "Label_9", name: "Taxes", type: "user" })
  );
  const made = await run(
    call(createLabel, {
      background_color: "#fb4c2f",
      label_list_visibility: "labelShow",
      name: "Taxes",
      text_color: "#ffffff",
    })
  );
  assert.ok(made._tag === "Success");
  assert.deepEqual(made.success, {
    id: "Label_9",
    name: "Taxes",
    type: "user",
  });
  await run(
    call(updateLabel, { id: "Label_9", message_list_visibility: "hide" })
  );
  await run(call(deleteLabel, { id: "Label_9" }));
  assert.deepEqual(
    sent.map((each) => [each.method, each.path, each.body]),
    [
      [
        "POST",
        `${ME}/labels`,
        {
          color: { backgroundColor: "#fb4c2f", textColor: "#ffffff" },
          labelListVisibility: "labelShow",
          name: "Taxes",
        },
      ],
      ["GET", `${ME}/labels/Label_9`, undefined],
      ["PATCH", `${ME}/labels/Label_9`, { messageListVisibility: "hide" }],
      ["DELETE", `${ME}/labels/Label_9`, undefined],
    ]
  );
});

test("profile, history and conversations", async () => {
  const { run, sent } = gmail((request) => {
    if (request.path.endsWith("/profile")) {
      return ok({
        emailAddress: "bo@example.com",
        historyId: "900",
        messagesTotal: 12,
        threadsTotal: 7,
      });
    }
    if (request.path.endsWith("/history")) {
      return ok({
        history: [
          {
            id: "901",
            messagesAdded: [{ message: { id: "m1", threadId: "t1" } }],
          },
        ],
        historyId: "905",
      });
    }
    return ok({
      nextPageToken: "n2",
      threads: [{ historyId: "88", id: "t1", snippet: "Hi" }],
    });
  });
  const profile = await run(call(getProfile, {}));
  assert.ok(profile._tag === "Success");
  assert.equal(profile.success.messagesTotal, 12);
  const history = await run(
    call(listHistory, { historyType: "messageAdded", startHistoryId: "900" })
  );
  assert.ok(history._tag === "Success");
  assert.equal(
    history.success.history[0]?.messagesAdded?.[0]?.message.id,
    "m1"
  );
  assert.deepEqual(sent[1]?.query, {
    historyTypes: "messageAdded",
    startHistoryId: "900",
  });
  const threads = await run(call(listThreads, { query: "from:ada" }));
  assert.ok(threads._tag === "Success");
  assert.deepEqual(threads.success, {
    next_page_token: "n2",
    threads: [{ history_id: "88", id: "t1", snippet: "Hi" }],
  });
  const bad = await run(call(listHistory, { startHistoryId: "../x" }));
  assert.ok(bad._tag === "Failure");
});

test("import and insert put a raw message in as base64url, within the size limit", async () => {
  const { run, sent } = gmail(() =>
    ok({ id: "m5", labelIds: ["INBOX"], threadId: "t5" })
  );
  const raw = Buffer.from("Subject: Hi\r\n\r\nHello").toString("base64");
  const imported = await run(
    once(importMessage, { never_mark_spam: true, raw })
  );
  assert.ok(imported._tag === "Success");
  assert.deepEqual(imported.success, {
    id: "m5",
    label_ids: ["INBOX"],
    thread_id: "t5",
  });
  assert.deepEqual(sent[0]?.body, {
    raw: b64("Subject: Hi\r\n\r\nHello"),
  });
  assert.deepEqual(sent[0]?.query, { neverMarkSpam: "true" });
  await run(call(insertMessage, { internal_date_source: "dateHeader", raw }));
  assert.equal(sent[1]?.path, `${ME}/messages`);
  const uploaded = await run(
    call(insertMessage, {
      label_ids: ["INBOX"],
      raw: Buffer.alloc(6 * 1024 * 1024, 65).toString("base64"),
    })
  );
  assert.ok(uploaded._tag === "Success");
  assert.equal(sent[2]?.path, `/upload${ME}/messages`);
  assert.deepEqual(sent[2]?.query, { uploadType: "multipart" });
  assert.match(
    Buffer.from(sent[2]?.body_base64 ?? "", "base64")
      .toString("latin1")
      .slice(0, 300),
    /\{"labelIds":\["INBOX"\]\}/u
  );
  const big = await run(
    call(insertMessage, {
      raw: Buffer.alloc(26 * 1024 * 1024).toString("base64"),
    })
  );
  assert.ok(big._tag === "Failure" && big.failure instanceof TooLarge);
  assert.equal(sent.length, 3);
});

test("watch asks Gmail to publish to a Pub/Sub topic, and stop ends it", async () => {
  const { run, sent } = gmail((request) =>
    request.path.endsWith("/watch")
      ? ok({ expiration: "1767225600000", historyId: "900" })
      : { body: null, status: 204 }
  );
  const watching = await run(
    once(startWatch, {
      topicName: "projects/demo/topics/mail",
    })
  );
  assert.ok(watching._tag === "Success");
  assert.deepEqual(sent[0]?.body, {
    topicName: "projects/demo/topics/mail",
  });
  const stopped = await run(call(stopWatch, {}));
  assert.ok(stopped._tag === "Success");
  assert.equal(sent[1]?.path, `${ME}/stop`);
});

test("a draft read as text, and replaced in place; a gone draft is DraftNotFound", async () => {
  const { run, sent } = gmail((request) => {
    if (request.path.endsWith("/drafts/gone")) {
      return refused(404, "Not Found");
    }
    return ok({
      id: "r1",
      message: {
        id: "m9",
        payload: {
          body: { data: b64("Draft text") },
          headers: [{ name: "Subject", value: "Hi" }],
          mimeType: "text/plain",
        },
        threadId: "t9",
      },
    });
  });
  const read = await run(call(getDraft, { id: "r1" }));
  assert.ok(read._tag === "Success");
  assert.equal(read.success.message.text, "Draft text");
  assert.deepEqual(sent[0]?.query, { format: "full" });
  const replaced = await run(
    call(updateDraft, { body: "New text", id: "r1", to: ["ada@example.com"] })
  );
  assert.ok(replaced._tag === "Success");
  assert.deepEqual(replaced.success.before, {
    bcc: null,
    cc: null,
    files: [],
    from: null,
    headers: [{ name: "Subject", value: "Hi" }],
    html: null,
    subject: "Hi",
    text: "Draft text",
    to: null,
  });
  assert.equal(sent[2]?.method, "PUT");
  const gone = await run(call(updateDraft, { body: "x", id: "gone" }));
  assert.ok(gone._tag === "Failure" && gone.failure instanceof DraftNotFound);
});
