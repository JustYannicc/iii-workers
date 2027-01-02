// The same mail in Gmail's two formats. A request that reaches the API on the tools' way fails here.
import "iii-effect/private";
import assert from "node:assert/strict";

import { toolReply, toolStandIn } from "connect/testing";
import type { ToolReply, ToolSent } from "connect/testing";
import { Result } from "effect";
import {
  gmailTools as published,
  googleRefusal,
} from "google-suite/testing/tools";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  getDraft,
  getMessage,
  listDrafts,
  listFilters,
  listLabels,
  listMessages,
  listThreads,
  readMessage,
  readThread,
} from "../src/contracts.ts";
import { gmailTools as tools } from "../src/tools.ts";
import { account, b64, gmail, ok } from "./harness.ts";

const WORK = { account: "work" };
const MAIL = { ...WORK, id: "m1" };
const THREAD = { ...WORK, id: "t1" };
const DRAFT = { ...WORK, id: "d1" };
const DATE = "2026-12-24T09:10:00Z";
const BODY = "Shall we go for lunch?";
const shared = {
  id: MAIL.id,
  threadId: THREAD.id,
  snippet: "Shall we",
  labelIds: ["INBOX"],
  internalDate: String(Date.parse(DATE)),
};
const envelope = {
  sender: "ada@example.com",
  toRecipients: ["bo@example.com"],
  ccRecipients: ["cy@example.com"],
  date: DATE,
  subject: "Lunch",
};
const message = {
  ...shared,
  ...envelope,
  addressDisplayNames: [{ emailAddress: "cy@example.com", displayName: "Cy" }],
  plaintextBody: BODY,
};
const draft = {
  ...envelope,
  id: DRAFT.id,
  messageId: MAIL.id,
  threadId: THREAD.id,
  plaintextBody: BODY,
  htmlBody: "<p>Lunch</p>",
};
const apiMail = {
  ...shared,
  payload: {
    headers: Object.entries({
      From: envelope.sender,
      To: "bo@example.com",
      Cc: "Cy <cy@example.com>",
      Date: DATE,
      Subject: envelope.subject,
    }).map(([name, value]) => ({ name, value })),
    body: { data: b64(BODY), size: BODY.length },
    mimeType: "text/plain",
  },
};

const through = (
  answer: (sent: ToolSent) => ToolReply,
  maxBodyChars = 20_000
) => {
  const stand = toolStandIn({ answer, published, tools });
  let routes = 0;
  const worker = gmail(() => ok({}), {
    door: stand.door,
    maxBodyChars,
    wayAt: () => {
      routes += 1;
      return "tools";
    },
  });
  return {
    ...worker,
    checked: (...expected: readonly ToolSent[]) => {
      assert.deepEqual(stand.sent, expected);
      assert.deepEqual([...worker.sent, ...stand.faults], []);
      assert.equal(routes, 1);
    },
  };
};

test.each([false, true])(
  "get_message matches the API, with the body requested only for read (%s)",
  async (whole) => {
    const tool = through(() => toolReply.answers(message), 9);
    const api = gmail(() => ok(apiMail), { maxBodyChars: 9 });
    const read = whole ? call(readMessage, MAIL) : call(getMessage, MAIL);
    const found = await tool.run(read);
    assert.ok(Result.isSuccess(found), String(found));
    const same = await api.run(read);
    assert.ok(Result.isSuccess(same), String(same));
    // Only the API shows the Reply-To header of a mail it reads.
    assert.deepEqual(found.success, {
      ...same.success,
      ...(whole && { reply_to_unknown: true }),
    });
    tool.checked({
      ...WORK,
      tool: "get_message",
      arguments: {
        messageId: "m1",
        messageFormat: whole ? "PLAIN_TEXT" : "MINIMAL",
      },
    });
    const event = await tool.eventOf(whole ? readMessage.id : getMessage.id);
    assert.doesNotMatch(JSON.stringify(event), /Lunch|Shall we|@example/u);
  }
);

test("a thread says when Google left messages out and which files have no size or usable id", async () => {
  const tool = through(
    () =>
      toolReply.answers({
        id: "t1",
        messageCount: 5,
        messages: [
          {
            ...message,
            attachments: [
              {
                filename: "plan.csv",
                id: "opaque",
                mimeType: "text/csv",
                partId: "1",
              },
            ],
            attachmentIds: ["opaque"],
          },
          { id: "m2", date: DATE, snippet: "More" },
          { id: "m3", date: DATE },
          { id: "m4", date: DATE, plaintextBody: "" },
        ],
      }),
    9
  );
  const result = await tool.run(call(readThread, THREAD));
  assert.ok(Result.isSuccess(result), String(result));
  assert.equal(result.success.messages_left_out, 1);
  assert.equal(result.success.drafts_excluded, true);
  assert.deepEqual(
    result.success.messages.map(({ id, thread_id, truncated }) => [
      id,
      thread_id,
      truncated,
    ]),
    [
      ["m1", "t1", true],
      ["m2", "t1", true],
      // Without a body Google has not said that the mail is empty.
      ["m3", "t1", true],
      ["m4", "t1", false],
    ]
  );
  const [first] = result.success.messages;
  assert.equal(first?.text, "Shall we ");
  assert.equal(first?.reply_to, null);
  assert.equal(first?.reply_to_unknown, true);
  assert.deepEqual(first?.attachments, []);
  assert.deepEqual(first?.attachments_without_size, [
    { filename: "plan.csv", mime_type: "text/csv", part_id: "1" },
  ]);
  tool.checked({
    ...WORK,
    tool: "get_thread",
    arguments: { threadId: "t1", messageFormat: "PLAIN_TEXT" },
  });
});

const withheld = {
  omittedContent: {
    omittedReasonCounts: [{ reason: "SPAM", omittedCount: 2 }],
  },
  nextPageToken: "more",
};
const page = {
  left_out: [{ reason: "SPAM", count: 2 }],
  next_page_token: "more",
};
const query = { ...WORK, page_token: "next", limit: 12, query: "is:unread" };
const asked = { pageToken: "next", pageSize: 12, query: query.query };

test("a thread page keeps the token and the omitted count, with the latest snippet", async () => {
  const tool = through(() =>
    toolReply.answers({
      ...withheld,
      threads: [{ id: "t1", messages: [{ snippet: message.snippet }] }],
    })
  );
  const found = await tool.run(call(listThreads, query));
  assert.ok(Result.isSuccess(found), String(found));
  assert.deepEqual(found.success, {
    ...page,
    threads: [{ id: "t1", history_id: null, snippet: message.snippet }],
  });
  tool.checked({
    ...WORK,
    tool: "search_threads",
    arguments: { ...asked, view: "THREAD_VIEW_SUMMARY" },
  });
});

test.each([
  [call(listThreads, { ...WORK, label_id: "INBOX" }), /label_id/u],
  [call(listThreads, { ...WORK, include_spam_trash: true }), /Spam and Trash/u],
  [call(listThreads, { ...WORK, limit: 51 }), /50 at most/u],
  [call(listMessages, query), /matching messages/u],
] as const)(
  "a search Google cannot do is refused before the request (%#)",
  async (read, reason) => {
    const tool = through(() => toolReply.answers({}));
    const found = await tool.run<
      unknown,
      { readonly _tag: string; readonly message: string }
    >(read);
    assert.ok(Result.isFailure(found));
    assert.match(found.failure.message, reason);
    tool.checked();
  }
);

test("each account lists labels its own way, including zero counts", async () => {
  const stand = toolStandIn({
    answer: () =>
      toolReply.answers({
        labels: [
          {
            labelId: "l1",
            name: "Lunch",
            labelType: "USER",
            messagesTotal: 9,
            messagesUnread: 0,
          },
        ],
      }),
    published,
    tools,
  });
  const label = { id: "l1", name: "Lunch", type: "user" };
  const api = gmail(
    ({ path }) =>
      ok(
        path.endsWith("/labels")
          ? { labels: [label] }
          : { ...label, messagesTotal: 9, messagesUnread: 0 }
      ),
    {
      accounts: [account("home"), account("work")],
      door: stand.door,
      onTools: ["work"],
    }
  );
  const result = await api.run(call(listLabels, { counts: true }));
  assert.ok(Result.isSuccess(result), String(result));
  assert.deepEqual(
    result.success.labels,
    ["home", "work"].map((name) => ({
      ...label,
      account: name,
      messages_total: 9,
      messages_unread: 0,
    }))
  );
  assert.deepEqual(
    api.sent.map((sent) => sent.account),
    ["home", "home"]
  );
  assert.deepEqual(stand.sent, [
    { ...WORK, tool: "list_labels", arguments: {} },
  ]);
  assert.deepEqual(stand.faults, []);
});

test("counts stay out unless asked for", async () => {
  const label = {
    labelId: "INBOX",
    name: "INBOX",
    labelType: "SYSTEM",
    messagesUnread: 7,
  };
  const tool = through(() => toolReply.answers({ labels: [label] }));
  const result = await tool.run(call(listLabels, WORK));
  assert.ok(Result.isSuccess(result));
  assert.deepEqual(result.success.labels, [
    { ...WORK, id: "INBOX", name: "INBOX", type: "system" },
  ]);
  tool.checked({ ...WORK, tool: "list_labels", arguments: {} });
});

test("a list gets the message id from the draft when necessary and never offers deletion", async () => {
  const tool = through(({ tool: name }) =>
    toolReply.answers(
      name === "list_drafts" ? { ...withheld, drafts: [{ id: "d1" }] } : draft
    )
  );
  const found = await tool.run(call(listDrafts, query));
  assert.ok(Result.isSuccess(found), String(found));
  assert.equal(found.success.drafts[0]?.message.id, "m1");
  assert.equal(found.success.drafts[0]?.id, "d1");
  assert.equal(found.success.drafts[0]?.deletable, null);
  assert.deepEqual(found.success.left_out, page.left_out);
  assert.equal(found.success.next_page_token, "more");
  tool.checked(
    {
      ...WORK,
      tool: "list_drafts",
      arguments: { ...asked, view: "DRAFT_VIEW_FULL" },
    },
    {
      ...WORK,
      tool: "get_draft",
      arguments: { draftId: "d1", messageFormat: "MINIMAL" },
    }
  );
});

test("a draft returns the text and HTML within the same limits and no approval to send", async () => {
  const tool = through(() => toolReply.answers(draft), 9);
  const found = await tool.run(call(getDraft, DRAFT));
  assert.ok(Result.isSuccess(found), String(found));
  assert.deepEqual(found.success, {
    deletable: null,
    files: [],
    hidden_parts: [],
    html: null,
    html_left_out: true,
    id: "d1",
    message: {
      attachments: [],
      cc: "cy@example.com",
      date: DATE,
      from: envelope.sender,
      id: "m1",
      label_ids: [],
      received_at: "2026-12-24T09:10:00.000Z",
      reply_to: null,
      reply_to_unknown: true,
      snippet: "",
      subject: "Lunch",
      text: "Shall we ",
      thread_id: "t1",
      to: "bo@example.com",
      truncated: true,
    },
    not_sendable: "not_shown_whole",
    sendable: null,
  });
  tool.checked({
    ...WORK,
    tool: "get_draft",
    arguments: { draftId: "d1", messageFormat: "FULL_CONTENT" },
  });
});

test("only Gmail's own NOT_FOUND means the draft is gone", async () => {
  const tool = through(() => googleRefusal(404, "NOT_FOUND"));
  const result = await tool.run(call(getDraft, DRAFT));
  assert.ok(Result.isFailure(result));
  assert.equal(result.failure._tag, "DraftNotFound");
  tool.checked({
    ...WORK,
    tool: "get_draft",
    arguments: { draftId: "d1", messageFormat: "FULL_CONTENT" },
  });
});

test("filters include every page and say which settings Google cannot show", async () => {
  const filter = {
    id: "f1",
    action: { addLabelIds: ["l1"], removeLabelIds: ["INBOX"] },
    criteria: {
      from: envelope.sender,
      hasAttachment: true,
      size: 10,
      sizeComparison: "LARGER",
      containWords: ["one", "two"],
      doesNotContainWords: ["three"],
    },
  };
  const tool = through(({ arguments: { pageToken } }) =>
    toolReply.answers(
      pageToken === undefined
        ? { nextPageToken: "next" }
        : { filters: [filter] }
    )
  );
  const found = await tool.run(call(listFilters, WORK));
  assert.ok(Result.isSuccess(found), String(found));
  const api = gmail(() =>
    ok({
      filter: [
        {
          ...filter,
          criteria: {
            from: envelope.sender,
            hasAttachment: true,
            size: 10,
            sizeComparison: "larger",
            query: '"one" OR "two"',
            negatedQuery: '"three"',
          },
        },
      ],
    })
  );
  const other = await api.run(call(listFilters, WORK));
  assert.ok(Result.isSuccess(other));
  assert.deepEqual(found.success, { ...other.success, incomplete: true });
  tool.checked(
    { ...WORK, tool: "list_filters", arguments: { pageSize: 50 } },
    {
      ...WORK,
      tool: "list_filters",
      arguments: { pageSize: 50, pageToken: "next" },
    }
  );
});

test("an unfinished list fails without returning its first page", async () => {
  const tool = through(() => toolReply.answers({ nextPageToken: "same" }));
  const found = await tool.run(call(listFilters, WORK));
  assert.ok(Result.isFailure(found));
  assert.equal(found.failure._tag, "UnexpectedAnswer");
  tool.checked(
    { ...WORK, tool: "list_filters", arguments: { pageSize: 50 } },
    {
      ...WORK,
      tool: "list_filters",
      arguments: { pageSize: 50, pageToken: "same" },
    }
  );
});

test.each([
  [call(getMessage, MAIL), { ...message, internalDate: "nonsense" }],
  [call(readMessage, MAIL), { ...message, id: "different" }],
  [
    call(readThread, THREAD),
    { id: "t1", messages: [{ id: "m2", threadId: "other", date: DATE }] },
  ],
  [call(listThreads, WORK), { threads: [{}] }],
  [call(listDrafts, WORK), { drafts: [{}] }],
  [call(listLabels, WORK), { labels: [{ labelId: "l1", name: "Secret" }] }],
  [call(getDraft, DRAFT), { id: "d1", date: DATE, threadId: "t1" }],
  [call(listFilters, WORK), { filters: [{ criteria: { subject: "Secret" } }] }],
] as const)(
  "unusable data fails without quoting the content (%#)",
  async (read, value) => {
    const tool = through(() => toolReply.answers(value));
    const result = await tool.run<
      unknown,
      { readonly _tag: string; readonly message: string }
    >(read);
    assert.ok(Result.isFailure(result));
    assert.equal(result.failure._tag, "UnexpectedAnswer");
    assert.doesNotMatch(result.failure.message, /Lunch|@example|Secret/u);
    assert.deepEqual(tool.sent, []);
  }
);

test("an empty draft page keeps the continuation even when the omitted count is unknown", async () => {
  const tool = through(() =>
    toolReply.answers({ nextPageToken: "again", omittedContent: {} })
  );
  const result = await tool.run(call(listDrafts, WORK));
  assert.ok(Result.isSuccess(result), String(result));
  assert.deepEqual(result.success, {
    drafts: [],
    left_out: [{ count: null, reason: "OMISSION_REASON_UNSPECIFIED" }],
    next_page_token: "again",
  });
  tool.checked({
    ...WORK,
    tool: "list_drafts",
    arguments: { pageSize: 20, view: "DRAFT_VIEW_FULL" },
  });
});

test("Google's empty object is an empty label list", async () => {
  const tool = through(() => toolReply.answers({}));
  const result = await tool.run(call(listLabels, WORK));
  assert.ok(Result.isSuccess(result));
  assert.deepEqual(result.success, { labels: [], missed: [] });
  tool.checked({ ...WORK, tool: "list_labels", arguments: {} });
});

test("a draft with HTML alone keeps it and reads its words", async () => {
  const tool = through(() =>
    toolReply.answers({
      id: "d1",
      messageId: "m1",
      threadId: "t1",
      date: DATE,
      htmlBody: "<p>Lunch</p>",
    })
  );
  const result = await tool.run(call(getDraft, DRAFT));
  assert.ok(Result.isSuccess(result));
  assert.equal(result.success.html, "<p>Lunch</p>");
  assert.equal(result.success.html_left_out, false);
  assert.equal(result.success.message.text, "Lunch");
  assert.equal(result.success.sendable, null);
  tool.checked({
    ...WORK,
    tool: "get_draft",
    arguments: { draftId: "d1", messageFormat: "FULL_CONTENT" },
  });
});
