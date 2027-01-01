// Functions that can go through Google's own tools: what they send, held to the schemas
// Google publishes, that a search answers as through the API, that asking in the middle does nothing
// twice, and that a refusal never leads to the API. Sending itself is in send-by-tools.test.ts.
import "iii-effect/private";
import assert from "node:assert/strict";

import { askedAtEveryStep, toolReply, toolStandIn } from "connect/testing";
import type { ToolReply, ToolSent } from "connect/testing";
import { Result } from "effect";
import {
  gmailTools as published,
  googleBlocked,
  googleDeclined,
} from "google-suite/testing/tools";
import { call } from "iii-effect";
import { test } from "vitest";

import { NotShownWhole } from "../src/asks.ts";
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
  searchMessages,
  sendDraft,
} from "../src/contracts.ts";
import { gmailTools as tools } from "../src/tools.ts";
import { DRAFT, SENDABLE } from "./drafts-there.ts";
import { once } from "./gate.ts";
import { account, gmail, ok } from "./harness.ts";

const message = (id: string, minutes: number, more = {}) => ({
  addressDisplayNames: [
    { displayName: "Ada Lovelace", emailAddress: "ada@example.com" },
    { displayName: "Lee, Sam", emailAddress: "sam@example.com" },
  ],
  date: `2026-12-24T09:${minutes}:00Z`,
  id,
  internalDate: String(Date.parse(`2026-12-24T09:${minutes}:30Z`)),
  labelIds: ["INBOX", "UNREAD"],
  sender: "ada@example.com",
  snippet: "Shall we",
  subject: "Lunch",
  toRecipients: ["sam@example.com", "plain@example.com"],
  ...more,
});

const answer = ({ arguments: { pageToken } }: ToolSent): ToolReply =>
  pageToken === undefined
    ? toolReply.answers({
        nextPageToken: "more",
        threads: [
          { id: "t1", messages: [message("m1", 10), message("m2", 30)] },
        ],
      })
    : toolReply.answers({
        threads: [{ id: "t2", messages: [message("m3", 20)] }],
      });

/** The draft to send, as the person read it whole. */
const APPROVED = { ...SENDABLE, account: "work", id: "r1" };

const byTools = (given = answer, names: readonly string[] = []) => {
  const stand = toolStandIn({ answer: given, published, tools });
  const { run, sent: toApi } = gmail(() => DRAFT, {
    accounts: names.map((name) => account(name)),
    door: stand.door,
    route: "tools",
  });
  return { ...stand, run, toApi };
};

test("a search over two accounts goes each account's own way", async () => {
  const stand = toolStandIn({ answer, published, tools });
  const { run, sent: toApi } = gmail(
    ({ path }) => (path.endsWith("/messages") ? ok({ messages: [] }) : ok({})),
    {
      accounts: [account("home"), account("work")],
      door: stand.door,
      onTools: ["work"],
    }
  );
  const found = await run(call(searchMessages, { query: "lunch" }));
  assert.ok(Result.isSuccess(found));
  assert.deepEqual(
    [...new Set(stand.sent.map((each) => each.account))],
    ["work"]
  );
  assert.deepEqual(
    toApi.map((each) => each.account),
    ["home"]
  );
});

test("both functions go to the API and call no tool, as shipped", async () => {
  const { door, sent } = toolStandIn({
    answer,
    published,
    tools,
  });
  const { run, sent: toApi } = gmail(
    ({ path }) => {
      if (path.endsWith("/messages")) {
        return ok({});
      }
      return path.endsWith("/send") ? ok({ id: "m9", threadId: "t9" }) : DRAFT;
    },
    { door }
  );
  const found = await run(
    call(searchMessages, { account: "work", query: "lunch" })
  );
  assert.ok(Result.isSuccess(found), String(found));
  const went = await run(once(sendDraft, APPROVED));
  assert.ok(Result.isSuccess(went), String(went));
  assert.equal(toApi.at(0)?.path, "/gmail/v1/users/me/messages");
  assert.equal(toApi.at(-1)?.path, "/gmail/v1/users/me/drafts/send");
  assert.deepEqual(sent, []);
});

test("a search answers the messages as through the API, newest first and no more than asked", async () => {
  const { faults, run, sent, toApi } = byTools();
  const result = await run(
    call(searchMessages, { account: "work", limit: 3, query: "from:ada" })
  );
  assert.ok(Result.isSuccess(result), String(result));
  assert.deepEqual(
    result.success.messages.map(({ id }) => id),
    ["m2", "m3", "m1"]
  );
  assert.deepEqual(result.success.messages[0], {
    account: "work",
    date: "2026-12-24T09:30:00Z",
    from: "Ada Lovelace <ada@example.com>",
    id: "m2",
    label_ids: ["INBOX", "UNREAD"],
    received_at: "2026-12-24T09:30:30.000Z",
    snippet: "Shall we",
    subject: "Lunch",
    thread_id: "t1",
    to: '"Lee, Sam" <sam@example.com>, plain@example.com',
  });
  const view = "THREAD_VIEW_MINIMAL";
  assert.deepEqual(
    sent.map(({ arguments: given }) => given),
    [
      { pageSize: 3, query: "from:ada", view },
      { pageSize: 1, pageToken: "more", query: "from:ada", view },
    ]
  );
  assert.deepEqual([...faults, ...toApi], []);
});

test("nothing found is an empty answer, and empty pages are followed only so far", async () => {
  const none = byTools(() => toolReply.answers({}));
  const result = await none.run(
    call(searchMessages, { account: "work", query: "x" })
  );
  assert.ok(Result.isSuccess(result));
  assert.deepEqual(result.success, { messages: [], missed: [] });
  const endless = byTools(() => toolReply.answers({ nextPageToken: "more" }));
  const some = await endless.run(
    call(searchMessages, { account: "work", query: "x" })
  );
  assert.equal(endless.sent.length, 4);
  assert.ok(Result.isSuccess(some));
  assert.deepEqual(some.success.incomplete, [
    { account: "work", left_out: [], more_pages: true },
  ]);
});

test("a search that found as many as asked says that there are pages behind them", async () => {
  const { run } = byTools();
  const result = await run(
    call(searchMessages, { account: "work", limit: 2, query: "from:ada" })
  );
  assert.ok(Result.isSuccess(result), String(result));
  assert.equal(result.success.messages.length, 2);
  assert.equal(result.success.incomplete?.[0]?.more_pages, true);
});

const omitted = (...counts: readonly Record<string, number | string>[]) => ({
  omittedContent: { omittedReasonCounts: counts },
});

test("a search says what Google left out, by kind and number, page by page", async () => {
  const { faults, run } = byTools(
    ({ account: name, arguments: { pageToken } }) => {
      if (name !== "work") {
        return toolReply.answers({ omittedContent: {} });
      }
      return pageToken === undefined
        ? toolReply.answers({
            nextPageToken: "more",
            ...omitted(
              { omittedCount: 2, reason: "SPAM" },
              { omittedCount: 1 }
            ),
          })
        : toolReply.answers(
            omitted(
              { omittedCount: 3, reason: "SPAM" },
              { omittedCount: 1, reason: "SUSPICIOUS_SENDER" }
            )
          );
    },
    ["personal", "work"]
  );
  const result = await run(call(searchMessages, { query: "x" }));
  assert.ok(Result.isSuccess(result), String(result));
  assert.deepEqual(result.success.incomplete, [
    {
      account: "work",
      left_out: [
        { count: 5, reason: "SPAM" },
        { count: 1, reason: "OMISSION_REASON_UNSPECIFIED" },
        { count: 1, reason: "SUSPICIOUS_SENDER" },
      ],
      more_pages: false,
    },
  ]);
  assert.deepEqual(faults, []);
});

test("a search of every account asks each, and names the one an administrator blocks", async () => {
  const { run, toApi } = byTools(
    (sent) => (sent.account === "work" ? googleBlocked : answer(sent)),
    ["personal", "work"]
  );
  const result = await run(call(searchMessages, { limit: 1, query: "x" }));
  assert.ok(Result.isSuccess(result));
  assert.deepEqual(
    result.success.messages.map((each) => each.account),
    ["personal"]
  );
  assert.deepEqual(
    result.success.missed.map((each) => each.account),
    ["work"]
  );
  assert.match(result.success.missed[0]?.reason ?? "", /administrator/iu);
  assert.deepEqual(toApi, []);
});

test("a draft approved by what it says is refused, with no tool called and the API not asked", async () => {
  const { run, sent, toApi } = byTools();
  const result = await run(once(sendDraft, APPROVED));
  assert.ok(
    Result.isFailure(result) && result.failure instanceof NotShownWhole,
    String(result)
  );
  assert.deepEqual([...sent, ...toApi], []);
});

test("each function may be asked at every step without doing anything twice", async () => {
  const options = {
    answer,
    published,
    tools,
    world: (door: ReturnType<typeof toolStandIn>["door"]) =>
      gmail(() => DRAFT, {
        accounts: ["personal", "work"].map((name) => account(name)),
        door,
        isDoorAll: true,
        route: "tools",
      }),
  };
  assert.equal(
    await askedAtEveryStep(
      searchMessages,
      { account: "work", limit: 3, query: "x" },
      options
    ),
    2
  );
  // Of every account, two of them with two pages each.
  assert.equal(
    await askedAtEveryStep(searchMessages, { limit: 3, query: "x" }, options),
    4
  );
  // It is not sent this way for now: the day it is, this says to ask it at each step.
  assert.equal(
    await askedAtEveryStep(sendDraft, APPROVED, {
      ...options,
      calling: once,
      refuses: (failure) => failure instanceof NotShownWhole,
    }),
    0
  );
});

const MAIL = { account: "work", id: "m1" };
const THREAD = { account: "work", id: "t1" };
const DRAFT_ID = { account: "work", id: "d1" };
const WORK = { account: "work" };
const readAnswer = ({ tool, arguments: { pageToken } }: ToolSent) => {
  switch (tool) {
    case "get_message": {
      return toolReply.answers(
        message("m1", 10, { threadId: "t1", plaintextBody: "Lunch" })
      );
    }
    case "get_thread": {
      return toolReply.answers({ id: "t1", messages: [message("m1", 10)] });
    }
    case "get_draft": {
      return toolReply.answers({
        id: "d1",
        messageId: "m1",
        threadId: "t1",
        date: "2026-12-24T09:10:00Z",
      });
    }
    case "list_drafts": {
      return toolReply.answers({ drafts: [{ id: "d1" }] });
    }
    case "list_filters": {
      return toolReply.answers(
        pageToken === undefined
          ? { nextPageToken: "next" }
          : { filters: [{ id: "f1" }] }
      );
    }
    case "list_labels": {
      return toolReply.answers({
        labels: [{ labelId: "INBOX", name: "INBOX", labelType: "SYSTEM" }],
      });
    }
    default: {
      return toolReply.answers({ threads: [{ id: "t1" }] });
    }
  }
};

test("each read can resume at every question, including later pages and other accounts", async () => {
  const options = {
    answer: readAnswer,
    published,
    tools,
    world: (door: ReturnType<typeof toolStandIn>["door"]) =>
      gmail(() => DRAFT, {
        accounts: [account("personal"), account("work")],
        door,
        isDoorAll: true,
        route: "tools",
      }),
  };
  assert.equal(await askedAtEveryStep(getMessage, MAIL, options), 1);
  assert.equal(await askedAtEveryStep(readMessage, MAIL, options), 1);
  assert.equal(await askedAtEveryStep(readThread, THREAD, options), 1);
  assert.equal(await askedAtEveryStep(listThreads, WORK, options), 1);
  assert.equal(
    await askedAtEveryStep(listLabels, { counts: true }, options),
    2
  );
  assert.equal(await askedAtEveryStep(listDrafts, WORK, options), 2);
  assert.equal(await askedAtEveryStep(getDraft, DRAFT_ID, options), 1);
  assert.equal(await askedAtEveryStep(listFilters, WORK, options), 2);
  assert.equal(
    await askedAtEveryStep(listMessages, WORK, {
      ...options,
      refuses: (why) =>
        why._tag === "ServiceUnavailable" &&
        why.message.includes("matching messages"),
    }),
    0
  );
});

const reads = [
  call(getMessage, MAIL),
  call(readMessage, MAIL),
  call(readThread, THREAD),
  call(listThreads, WORK),
  call(listLabels, WORK),
  call(listDrafts, WORK),
  call(getDraft, DRAFT_ID),
  call(listFilters, WORK),
] as const;

test.each([
  ["a person's no", googleDeclined, "ToolRefused"],
  ["an administrator's no", googleBlocked, "ToolRefused"],
  ["a limit", toolReply.http(429), "ToolRefused"],
  ["a lost answer", toolReply.breaks, "ServiceUnavailable"],
] as const)(
  "each read stops at %s without asking the API",
  async (_, reply, tag) => {
    const stand = byTools(() => reply);
    await Promise.all(
      reads.map(async (read) => {
        const result = await stand.run<unknown, { readonly _tag: string }>(
          read
        );
        assert.ok(Result.isFailure(result), String(result));
        assert.equal(result.failure._tag, tag);
        assert.ok(!("may_have_run" in result.failure));
      })
    );
    assert.equal(stand.sent.length, reads.length);
    assert.deepEqual([...stand.toApi, ...stand.faults], []);
  }
);
