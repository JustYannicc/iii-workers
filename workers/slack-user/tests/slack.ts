// A stand-in for Slack's Web API behind a stand-in for connect: answers shaped as Slack's
// documentation shows them, extra fields included, so the tests see what the contracts keep.
// No engine, no connect, no Slack.
import { serve } from "iii-effect";
import { withConnect } from "signalbox-connect/testing";
import type { Answer, Sent } from "signalbox-connect/testing";

import {
  addReactionLive,
  listMessagesLive,
  listRepliesLive,
  messagePermalinkLive,
  postMessageLive,
  searchMessagesLive,
} from "../src/messages.ts";
import {
  findUserLive,
  getConversationLive,
  getUserLive,
  listConversationsLive,
  listUsersLive,
} from "../src/people.ts";

export const MESSAGE = {
  blocks: [{ type: "rich_text" }],
  client_msg_id: "not part of the contract",
  reactions: [{ count: 1, name: "eyes", users: ["U0AAAAAAA"] }],
  reply_count: 2,
  team: "T0AAAAAAA",
  text: "Shipping the release at 3",
  thread_ts: "1765180800.000100",
  ts: "1765180800.000100",
  type: "message",
  user: "U0AAAAAAA",
};

// A reply as Slack sends one: in the thread, without a count of its own.
const { reply_count: _count, ...REPLY } = MESSAGE;

export const USER = {
  color: "9f69e7",
  deleted: false,
  id: "U0AAAAAAA",
  is_bot: false,
  name: "ada",
  profile: {
    display_name: "Ada",
    email: "ada@example.com",
    image_72: "not part of the contract",
    real_name: "Ada Lovelace",
    title: "Engineer",
  },
  real_name: "Ada Lovelace",
  team_id: "T0AAAAAAA",
  tz: "Europe/London",
};

export const CHANNEL = {
  created: 1_700_000_000,
  id: "C0AAAAAAA",
  is_archived: false,
  is_channel: true,
  is_member: true,
  is_private: false,
  name: "releases",
  name_normalized: "not part of the contract",
  purpose: { creator: "U0AAAAAAA", last_set: 0, value: "Release talk" },
  topic: { creator: "U0AAAAAAA", last_set: 0, value: "" },
};

/** Slack's answer to each method, as its documentation shows it. */
export const ANSWERS: Record<string, unknown> = {
  "/api/chat.getPermalink": {
    channel: "C0AAAAAAA",
    ok: true,
    permalink: "https://example.slack.com/archives/C0AAAAAAA/p1765180800000100",
  },
  "/api/chat.postMessage": {
    channel: "C0AAAAAAA",
    message: { ...MESSAGE, ts: "1765180900.000200" },
    ok: true,
    ts: "1765180900.000200",
  },
  "/api/conversations.history": {
    has_more: true,
    messages: [MESSAGE],
    ok: true,
    pin_count: 0,
    response_metadata: { next_cursor: "bmV4dA==" },
  },
  "/api/conversations.info": { channel: CHANNEL, ok: true },
  "/api/conversations.list": {
    channels: [CHANNEL],
    ok: true,
    response_metadata: { next_cursor: "" },
  },
  "/api/conversations.replies": {
    has_more: false,
    messages: [MESSAGE, { ...REPLY, ts: "1765180850.000300" }],
    ok: true,
  },
  "/api/reactions.add": { ok: true },
  "/api/search.messages": {
    messages: {
      matches: [
        {
          channel: { id: "C0AAAAAAA", is_private: false, name: "releases" },
          iid: "not part of the contract",
          permalink:
            "https://example.slack.com/archives/C0AAAAAAA/p1765180800000100",
          team: "T0AAAAAAA",
          text: "Shipping the release at 3",
          ts: "1765180800.000100",
          type: "message",
          user: "U0AAAAAAA",
          username: "ada",
        },
      ],
      pagination: {
        first: 1,
        last: 1,
        page: 1,
        page_count: 3,
        per_page: 20,
        total_count: 41,
      },
      paging: { count: 20, page: 1, pages: 3, total: 41 },
      total: 41,
    },
    ok: true,
    query: "release",
  },
  "/api/users.conversations": {
    channels: [CHANNEL, { id: "D0AAAAAAA", is_im: true, user: "U0BBBBBBB" }],
    ok: true,
    response_metadata: { next_cursor: "" },
  },
  "/api/users.info": { ok: true, user: USER },
  "/api/users.list": {
    members: [USER],
    ok: true,
    response_metadata: { next_cursor: "ZGM=" },
  },
  "/api/users.lookupByEmail": { ok: true, user: USER },
};

const functions = serve(
  searchMessagesLive,
  listMessagesLive,
  listRepliesLive,
  postMessageLive,
  messagePermalinkLive,
  addReactionLive,
  listConversationsLive,
  getConversationLive,
  getUserLive,
  listUsersLive,
  findUserLive
);

/** The worker's functions with Slack behind connect; `answer` overrides Slack for one test. */
export const withSlack = (answer?: (sent: Sent) => Answer | undefined) =>
  withConnect(
    functions,
    (sent) =>
      answer?.(sent) ?? {
        body: ANSWERS[sent.path] ?? { error: "unknown_method", ok: false },
        status: 200,
      }
  );
