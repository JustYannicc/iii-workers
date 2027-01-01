// Reading: what the functions ask Gmail (through connect) and what they make of its answers.
import assert from "node:assert/strict";

import { refusedWith } from "connect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  getAttachment,
  getOriginal,
  getMessage,
  listLabels,
  listMessages,
  readMessage,
  readThread,
  searchMessages,
  ServiceRefused,
} from "../src/contracts.ts";
import { account, b64, gmail, ok, refused } from "./harness.ts";

const metadata = (id: string, at: string, subject: string) => ({
  id,
  internalDate: String(Date.parse(at)),
  labelIds: ["INBOX", "UNREAD"],
  payload: {
    headers: [
      { name: "From", value: "Ada <ada@example.com>" },
      { name: "To", value: "bo@example.com" },
      { name: "subject", value: subject },
      { name: "Date", value: "Mon, 7 Dec 2026 10:00:00 +0000" },
    ],
  },
  snippet: `About ${subject}`,
  threadId: `t-${id}`,
});

test("listing messages passes the search to Gmail and answers ids with the next page", async () => {
  const { run, sent } = gmail(() =>
    ok({
      messages: [{ id: "m1", threadId: "t1" }],
      nextPageToken: "p2",
      resultSizeEstimate: 1,
    })
  );
  const result = await run(
    call(listMessages, {
      account: "work",
      label_id: "INBOX",
      query: "is:unread",
    })
  );
  assert.deepEqual(sent, [
    {
      account: "work",
      method: "GET",
      path: "/gmail/v1/users/me/messages",
      query: { labelIds: "INBOX", maxResults: "20", q: "is:unread" },
      service: "gmail",
    },
  ]);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    messages: [{ id: "m1", thread_id: "t1" }],
    next_page_token: "p2",
  });
});

test("getting a message asks for its headers only and picks out who, what and when", async () => {
  const { run, sent } = gmail(() =>
    ok(metadata("m1", "2026-12-07T10:00:00.000Z", "Plants"))
  );
  const result = await run(call(getMessage, { id: "m1" }));
  assert.deepEqual(sent[0]?.query, { format: "metadata" });
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    date: "Mon, 7 Dec 2026 10:00:00 +0000",
    from: "Ada <ada@example.com>",
    id: "m1",
    label_ids: ["INBOX", "UNREAD"],
    received_at: "2026-12-07T10:00:00.000Z",
    snippet: "About Plants",
    subject: "Plants",
    thread_id: "t-m1",
    to: "bo@example.com",
  });
});

test("an id that is not an id never becomes part of the address", async () => {
  const { run, sent } = gmail(() => ok({}));
  const results = await Promise.all([
    run(call(getMessage, { id: "../labels" })),
    run(call(readThread, { id: "t1/../../x" })),
    run(
      call(getAttachment, {
        attachment_id: "a",
        message_id: "../x",
        mime_type: "text/plain",
      })
    ),
  ]);
  assert.deepEqual(
    results.map((each) => each._tag),
    ["Failure", "Failure", "Failure"]
  );
  assert.deepEqual(sent, []);
});

test("Google's refusal reaches the caller by its status, never its message", async () => {
  const { run } = gmail(() => refused(404, "Requested entity was not found."));
  const result = await run(call(getMessage, { id: "gone" }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceRefused
  );
  assert.deepEqual(refusedWith(result.failure), {
    code: "other",
    status: 404,
  });
  assert.ok(!result.failure.message.includes("Requested entity"));
});

test("a search asks every account with Gmail on, newest first across them, each with its account", async () => {
  const { eventOf, run, sent } = gmail(
    (request) => {
      if (request.path.endsWith("/messages")) {
        return ok({
          messages: [{ id: `${request.account}-1`, threadId: "t" }],
        });
      }
      const id = request.path.split("/").at(-1) ?? "";
      return ok(
        metadata(
          id,
          id.startsWith("work")
            ? "2026-12-07T09:00:00Z"
            : "2026-12-07T11:00:00Z",
          id
        )
      );
    },
    {
      accounts: [
        account("personal"),
        account("work"),
        account("photos", ["photos"]),
      ],
    }
  );
  const result = await run(call(searchMessages, { query: "from:ada" }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.messages.map((each) => [
      each.account,
      each.id,
      each.subject,
    ]),
    [
      ["personal", "personal-1", "personal-1"],
      ["work", "work-1", "work-1"],
    ]
  );
  assert.deepEqual(result.success.missed, []);
  assert.deepEqual(
    sent
      .filter((each) => each.path.endsWith("/messages"))
      .map((each) => [each.account, each.query]),
    [
      ["personal", { maxResults: "20", q: "from:ada" }],
      ["work", { maxResults: "20", q: "from:ada" }],
    ]
  );
  const event = await eventOf("gmail::messages::search");
  assert.deepEqual(event?.accounts, {
    answered: ["personal", "work"],
    failed: [],
    waiting: [],
  });
  assert.doesNotMatch(JSON.stringify(event), /ada@example\.com|from:ada/u);
});

test("a search that reached its limit says which account has more", async () => {
  const { run } = gmail(
    (request) => {
      if (!request.path.endsWith("/messages")) {
        return ok(metadata("m1", "2026-12-07T09:00:00Z", "x"));
      }
      const messages = [{ id: "m1", threadId: "t" }];
      return ok(
        request.account === "work"
          ? { messages, nextPageToken: "p2" }
          : { messages }
      );
    },
    { accounts: [account("personal"), account("work")] }
  );
  const result = await run(call(searchMessages, { limit: 1, query: "x" }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.incomplete, [
    { account: "work", left_out: [], more_pages: true },
  ]);
});

test("an account name connect could never have is refused before anything is asked", async () => {
  const { run, sent } = gmail(() => ok({}), {
    accounts: [account("personal")],
  });
  const result = await run(
    call(searchMessages, { account: "Work Acct", query: "x" })
  );
  assert.ok(result._tag === "Failure");
  assert.deepEqual(sent, []);
});

test("a search names the account it could not ask and still answers from the others", async () => {
  const { run } = gmail(
    (request) => {
      if (request.account === "work") {
        return refused(403, "Gmail API has not been used in project.");
      }
      return request.path.endsWith("/messages")
        ? ok({ messages: [{ id: "p1", threadId: "t" }] })
        : ok(metadata("p1", "2026-12-07T09:00:00Z", "x"));
    },
    { accounts: [account("personal"), account("work")] }
  );
  const result = await run(call(searchMessages, { query: "is:unread" }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.messages.map((each) => each.id),
    ["p1"]
  );
  assert.equal(result.success.missed[0]?.account, "work");
});

const FULL = {
  id: "m1",
  internalDate: "1733565600000",
  labelIds: ["INBOX"],
  payload: {
    headers: [
      { name: "From", value: "Ada <ada@example.com>" },
      { name: "Cc", value: "cy@example.com" },
      { name: "Subject", value: "Plan" },
    ],
    mimeType: "multipart/mixed",
    parts: [
      {
        mimeType: "multipart/alternative",
        parts: [
          {
            body: { data: b64("<p>The plan, attached.</p>") },
            mimeType: "text/html",
          },
        ],
      },
      {
        body: { attachmentId: "att-1", size: 12 },
        filename: "plan.csv",
        mimeType: "text/csv",
        partId: "1",
      },
    ],
  },
  snippet: "The plan",
  threadId: "t1",
};

test("reading a message asks for all of it and answers its text and attachments", async () => {
  const { eventOf, run, sent } = gmail(() => ok(FULL));
  const result = await run(call(readMessage, { id: "m1" }));
  assert.deepEqual(sent[0]?.query, { format: "full" });
  assert.ok(result._tag === "Success");
  assert.equal(result.success.text, "The plan, attached.");
  assert.equal(result.success.cc, "cy@example.com");
  assert.equal(result.success.truncated, false);
  assert.deepEqual(result.success.attachments, [
    {
      attachment_id: "att-1",
      filename: "plan.csv",
      mime_type: "text/csv",
      part_id: "1",
      size: 12,
    },
  ]);
  const event = await eventOf("gmail::messages::read");
  assert.doesNotMatch(JSON.stringify(event), /plan|ada@/iu);
});

test("a message says where its sender wants answers, and null where that is the sender", async () => {
  const { payload } = FULL;
  const elsewhere = { name: "Reply-To", value: "Desk <desk@example.com>" };
  const { run } = gmail(({ path }) =>
    ok(
      path.endsWith("/m2")
        ? {
            ...FULL,
            payload: { ...payload, headers: [...payload.headers, elsewhere] },
          }
        : FULL
    )
  );
  for (const [id, reply_to] of [
    ["m1", null],
    ["m2", "Desk <desk@example.com>"],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one read after the other.
    const result = await run(call(readMessage, { id }));
    assert.ok(result._tag === "Success");
    assert.equal(result.success.reply_to, reply_to);
  }
});

test("a long text is cut at the maxBodyChars setting and says so", async () => {
  const long = {
    ...FULL,
    payload: { body: { data: b64("x".repeat(900)) }, mimeType: "text/plain" },
  };
  const { run } = gmail(() => ok(long), { maxBodyChars: 500 });
  const result = await run(call(readMessage, { id: "m1" }));
  assert.ok(result._tag === "Success");
  assert.equal(result.success.text.length, 500);
  assert.equal(result.success.truncated, true);
});

test("reading a thread answers every message, oldest first as Gmail lists them", async () => {
  const { run, sent } = gmail(() =>
    ok({ id: "t1", messages: [FULL, { ...FULL, id: "m2" }] })
  );
  const result = await run(call(readThread, { id: "t1" }));
  assert.equal(sent[0]?.path, "/gmail/v1/users/me/threads/t1");
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.messages.map((each) => each.id),
    ["m1", "m2"]
  );
});

test("a text attachment comes back as text", async () => {
  const { run, sent } = gmail(() => ok({ data: b64("a,b\n1,2\n"), size: 8 }));
  const result = await run(
    call(getAttachment, {
      attachment_id: "att-1",
      message_id: "m1",
      mime_type: "text/csv",
    })
  );
  assert.equal(
    sent[0]?.path,
    "/gmail/v1/users/me/messages/m1/attachments/att-1"
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    data: Buffer.from("a,b\n1,2\n").toString("base64"),
    mime_type: "text/csv",
    note: null,
    size: 8,
    text: "a,b\n1,2\n",
    truncated: false,
  });
});

test("any other attachment comes back as its bytes, and a too-large one as its size", async () => {
  const pdf = Buffer.from("%PDF-1.4 tiny");
  const { run } = gmail((request) =>
    request.path.endsWith("/big")
      ? ok({
          data: Buffer.alloc(11 * 1024 * 1024).toString("base64url"),
          size: 11 * 1024 * 1024,
        })
      : ok({ data: pdf.toString("base64url"), size: pdf.length })
  );
  const result = await run(
    call(getAttachment, {
      attachment_id: "att-1",
      message_id: "m1",
      mime_type: "application/pdf",
    })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.text, null);
  assert.equal(result.success.data, pdf.toString("base64"));
  const big = await run(
    call(getAttachment, {
      attachment_id: "big",
      message_id: "m1",
      mime_type: "application/zip",
    })
  );
  assert.ok(big._tag === "Success");
  assert.equal(big.success.data, null);
  assert.equal(big.success.size, 11 * 1024 * 1024);
  assert.match(big.success.note ?? "", /maxAttachmentMegabytes/u);
});

test("labels of every account, with counts asked one label at a time", async () => {
  const { run, sent } = gmail(
    (request) =>
      request.path.endsWith("/labels")
        ? ok({ labels: [{ id: "INBOX", name: "INBOX", type: "system" }] })
        : ok({
            id: "INBOX",
            messagesTotal: 40,
            messagesUnread: 3,
            name: "INBOX",
            type: "system",
          }),
    { accounts: [account("personal"), account("work")] }
  );
  const result = await run(call(listLabels, { counts: true }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.labels, [
    {
      account: "personal",
      id: "INBOX",
      messages_total: 40,
      messages_unread: 3,
      name: "INBOX",
      type: "system",
    },
    {
      account: "work",
      id: "INBOX",
      messages_total: 40,
      messages_unread: 3,
      name: "INBOX",
      type: "system",
    },
  ]);
  assert.equal(sent.length, 4);
});

test("labels without counts are one request per account", async () => {
  const { run, sent } = gmail(() =>
    ok({ labels: [{ id: "Label_1", name: "Receipts", type: "user" }] })
  );
  const result = await run(call(listLabels, { account: "work" }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.labels, [
    { account: "work", id: "Label_1", name: "Receipts", type: "user" },
  ]);
  assert.equal(sent.length, 1);
});

test("Show original: the message as it arrived, asked for as raw", async () => {
  const source =
    "From: Ada <ada@example.com>\r\nSubject: Plants\r\n\r\nDid you water them?";
  const { run, sent } = gmail(() =>
    ok({ id: "m1", raw: b64(source), threadId: "t1" })
  );
  const result = await run(call(getOriginal, { id: "m1" }));
  assert.deepEqual(sent[0]?.query, { format: "raw" });
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    raw: source,
    size: source.length,
    truncated: false,
  });
});
