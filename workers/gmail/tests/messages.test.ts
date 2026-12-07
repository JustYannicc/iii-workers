// The functions on a test worker with a stand-in for connect: what they ask connect to send, and
// what they make of Gmail's answers. No engine, no connect, no Google.
import assert from "node:assert/strict";
import { test } from "node:test";

import { call, serve } from "iii-effect";
import { withConnect } from "signalbox-connect/testing";

import { getMessage, listMessages, ServiceRefused } from "../src/contracts.ts";
import {
  getMessageLive,
  listLabelsLive,
  listMessagesLive,
} from "../src/messages.ts";

const functions = serve(listMessagesLive, getMessageLive, listLabelsLive);

await test("listing messages passes the search to Gmail and answers ids with the next page", async () => {
  const { run, sent } = withConnect(functions, {
    body: {
      messages: [{ id: "m1", threadId: "t1" }],
      nextPageToken: "p2",
      resultSizeEstimate: 1,
    },
    status: 200,
  });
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

await test("an empty mailbox is an empty list on its last page", async () => {
  const { run } = withConnect(functions, {
    body: { resultSizeEstimate: 0 },
    status: 200,
  });
  const result = await run(call(listMessages, {}));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { messages: [], next_page_token: null });
});

await test("reading a message asks for its headers only and picks out who, what and when", async () => {
  const { run, sent } = withConnect(functions, {
    body: {
      id: "m1",
      internalDate: "1733565600000",
      labelIds: ["INBOX", "UNREAD"],
      payload: {
        headers: [
          { name: "From", value: "Ada <ada@example.com>" },
          { name: "subject", value: "Plants" },
        ],
      },
      snippet: "Did you water them?",
      threadId: "t1",
    },
    status: 200,
  });
  const result = await run(call(getMessage, { id: "m1" }));
  assert.deepEqual(sent[0]?.query, { format: "metadata" });
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    date: null,
    from: "Ada <ada@example.com>",
    id: "m1",
    label_ids: ["INBOX", "UNREAD"],
    received_at: "2024-12-07T10:00:00.000Z",
    snippet: "Did you water them?",
    subject: "Plants",
    thread_id: "t1",
    to: null,
  });
});

await test("an id that is not an id never becomes part of the address", async () => {
  const { run, sent } = withConnect(functions, { body: {}, status: 200 });
  const result = await run(call(getMessage, { id: "../labels" }));
  assert.ok(result._tag === "Failure");
  assert.deepEqual(sent, []);
});

await test("Google's error message reaches the caller", async () => {
  const { run } = withConnect(functions, {
    body: { error: { code: 404, message: "Requested entity was not found." } },
    status: 404,
  });
  const result = await run(call(getMessage, { id: "gone" }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceRefused
  );
  assert.equal(
    result.failure.message,
    "Gmail answered HTTP 404: Requested entity was not found."
  );
});
