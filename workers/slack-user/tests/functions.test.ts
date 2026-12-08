// The functions against a stand-in for Slack behind a stand-in for connect: what they ask connect
// to send, and what they make of Slack's answer.
import assert from "node:assert/strict";
import { test } from "node:test";

import { call } from "iii-effect";

import {
  addReaction,
  findUser,
  getConversation,
  getUser,
  messagePermalink,
  listConversations,
  listMessages,
  listReplies,
  listUsers,
  postMessage,
  searchMessages,
  ServiceRefused,
  SlackRefused,
} from "../src/contracts.ts";
import { service } from "../src/service.ts";
import { CHANNEL, MESSAGE, USER, withSlack } from "./slack.ts";

const {
  blocks: _b,
  client_msg_id: _c,
  team: _t,
  type: _y,
  ...KEPT_MESSAGE
} = MESSAGE;

await test("searching asks Slack's search for the account and keeps one page of matches", async () => {
  const { run, sent } = withSlack();
  const result = await run(
    call(searchMessages, {
      account: "work",
      count: 20,
      query: "release",
      sort: "timestamp",
    })
  );
  assert.deepEqual(sent, [
    {
      account: "work",
      method: "GET",
      path: "/api/search.messages",
      query: { count: "20", query: "release", sort: "timestamp" },
      service: "slack-user",
    },
  ]);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    messages: [
      {
        channel: { id: "C0AAAAAAA", name: "releases" },
        permalink:
          "https://example.slack.com/archives/C0AAAAAAA/p1765180800000100",
        text: "Shipping the release at 3",
        ts: "1765180800.000100",
        user: "U0AAAAAAA",
        username: "ada",
      },
    ],
    page: 1,
    pages: 3,
    total: 41,
  });
});

await test("a conversation's history keeps the contract's fields and passes Slack's cursor on", async () => {
  const { run, sent } = withSlack();
  const result = await run(
    call(listMessages, { channel: "C0AAAAAAA", limit: 10 })
  );
  assert.deepEqual(sent[0]?.query, { channel: "C0AAAAAAA", limit: "10" });
  assert.equal(sent[0]?.path, "/api/conversations.history");
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    messages: [KEPT_MESSAGE],
    next_cursor: "bmV4dA==",
  });
});

await test("a thread without a further page says so with a null cursor", async () => {
  const { run, sent } = withSlack();
  const result = await run(
    call(listReplies, { channel: "C0AAAAAAA", ts: "1765180800.000100" })
  );
  // Left to Slack a thread would come 1000 at a time; the usual page is always sent.
  assert.deepEqual(sent[0]?.query, {
    channel: "C0AAAAAAA",
    limit: "50",
    ts: "1765180800.000100",
  });
  assert.ok(result._tag === "Success");
  assert.equal(result.success.messages.length, 2);
  assert.equal(result.success.next_cursor, null);
});

await test("posting sends only the given fields as JSON and returns the new message's ts", async () => {
  const { run, sent } = withSlack();
  const result = await run(
    call(postMessage, {
      account: "personal",
      channel: "C0AAAAAAA",
      text: "On it",
      thread_ts: "1765180800.000100",
    })
  );
  assert.deepEqual(sent, [
    {
      account: "personal",
      body: {
        channel: "C0AAAAAAA",
        text: "On it",
        thread_ts: "1765180800.000100",
      },
      method: "POST",
      path: "/api/chat.postMessage",
      service: "slack-user",
    },
  ]);
  assert.ok(result._tag === "Success");
  assert.equal(result.success.ts, "1765180900.000200");
  assert.equal(result.success.channel, "C0AAAAAAA");
});

await test("Slack's ok: false reaches the caller as SlackRefused with its code and the scope it needs", async () => {
  const { run } = withSlack(() => ({
    body: {
      error: "missing_scope",
      needed: "chat:write",
      ok: false,
      provided: "search:read",
    },
    status: 200,
  }));
  const result = await run(
    call(postMessage, { channel: "C0AAAAAAA", text: "Hi" })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof SlackRefused
  );
  assert.equal(result.failure.error, "missing_scope");
  assert.equal(result.failure.needed, "chat:write");
  assert.equal(
    result.failure.message,
    "Slack refused chat.postMessage: missing_scope (needs chat:write)"
  );
});

await test("an HTTP refusal, such as a rate limit, stays ServiceRefused", async () => {
  const { run } = withSlack(() => ({
    body: { error: "ratelimited", ok: false },
    status: 429,
  }));
  const result = await run(call(listMessages, { channel: "C0AAAAAAA" }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceRefused
  );
  assert.equal(result.failure.status, 429);
});

await test("reacting again with the same emoji is a success, and the reaction goes as JSON", async () => {
  const { run, sent } = withSlack(() => ({
    body: { error: "already_reacted", ok: false },
    status: 200,
  }));
  const input = {
    channel: "C0AAAAAAA",
    name: "thumbsup::skin-tone-3",
    ts: "1765180800.000100",
  };
  const result = await run(call(addReaction, input));
  assert.deepEqual(sent, [
    {
      body: {
        channel: "C0AAAAAAA",
        name: "thumbsup::skin-tone-3",
        timestamp: "1765180800.000100",
      },
      method: "POST",
      path: "/api/reactions.add",
      service: "slack-user",
    },
  ]);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, input);
});

await test("a reaction Slack does not know still fails", async () => {
  const { run } = withSlack(() => ({
    body: { error: "invalid_name", ok: false },
    status: 200,
  }));
  const result = await run(
    call(addReaction, {
      channel: "C0AAAAAAA",
      name: "nope",
      ts: "1765180800.000100",
    })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof SlackRefused
  );
});

await test("the person's conversations are every kind they are in; include_not_joined lists all channels", async () => {
  const { run, sent } = withSlack();
  const mine = await run(call(listConversations, {}));
  const all = await run(
    call(listConversations, {
      include_not_joined: true,
      types: ["public_channel"],
    })
  );
  assert.deepEqual(
    sent.map(({ path, query }) => ({ path, query })),
    [
      {
        path: "/api/users.conversations",
        query: {
          limit: "100",
          types: "public_channel,private_channel,mpim,im",
        },
      },
      {
        path: "/api/conversations.list",
        query: { limit: "100", types: "public_channel" },
      },
    ]
  );
  assert.ok(mine._tag === "Success" && all._tag === "Success");
  assert.deepEqual(mine.success.conversations[1], {
    id: "D0AAAAAAA",
    is_im: true,
    user: "U0BBBBBBB",
  });
  assert.equal(mine.success.next_cursor, null);
  const { name_normalized: _n, ...channel } = CHANNEL;
  assert.deepEqual(all.success.conversations, [
    { ...channel, purpose: { value: "Release talk" }, topic: { value: "" } },
  ]);
});

await test("people are found by email address and listed with Slack's cursor", async () => {
  const { run, sent } = withSlack();
  const found = await run(call(findUser, { email: "ada@example.com" }));
  const listed = await run(call(listUsers, { limit: 50 }));
  assert.equal(sent[0]?.path, "/api/users.lookupByEmail");
  assert.deepEqual(sent[0]?.query, { email: "ada@example.com" });
  assert.ok(found._tag === "Success" && listed._tag === "Success");
  const { color: _c2, team_id: _t2, ...user } = USER;
  const { image_72: _i, ...profile } = USER.profile;
  assert.deepEqual(found.success, { ...user, profile });
  assert.equal(listed.success.next_cursor, "ZGM=");
});

await test("an id that is not a Slack id never reaches Slack", async () => {
  const { run, sent } = withSlack();
  const result = await run(call(listMessages, { channel: "../admin" }));
  assert.ok(result._tag === "Failure");
  assert.deepEqual(sent, []);
});

await test("the description asks for a person's token the way Slack hands it out", () => {
  const { api, auth, identity } = service.service;
  assert.ok(auth.type === "oauth2");
  // Fields of connect's newer description; read untyped so this holds before and after.
  const scopeParam: unknown = Reflect.get(auth, "scope_param");
  const tokenPath: unknown = Reflect.get(auth, "token_path");
  const tokenRefused: unknown = Reflect.get(api, "token_refused");
  assert.deepEqual(
    { scope_param: scopeParam, token_path: tokenPath },
    { scope_param: "user_scope", token_path: "authed_user" }
  );
  assert.deepEqual(tokenRefused, {
    field: "error",
    values: [
      "invalid_auth",
      "token_revoked",
      "token_expired",
      "account_inactive",
    ],
  });
  assert.equal(identity?.path, "/api/auth.test");
});

await test("a permalink is asked for by the message's ts, as Slack names it", async () => {
  const { run, sent } = withSlack();
  const result = await run(
    call(messagePermalink, { channel: "C0AAAAAAA", ts: "1765180800.000100" })
  );
  assert.deepEqual(sent[0]?.path, "/api/chat.getPermalink");
  assert.deepEqual(sent[0]?.query, {
    channel: "C0AAAAAAA",
    message_ts: "1765180800.000100",
  });
  assert.ok(result._tag === "Success");
  assert.equal(
    result.success.permalink,
    "https://example.slack.com/archives/C0AAAAAAA/p1765180800000100"
  );
});

await test("one conversation and one person come out of Slack's envelope", async () => {
  const { run, sent } = withSlack();
  const conversation = await run(
    call(getConversation, { account: "work", channel: "C0AAAAAAA" })
  );
  const person = await run(call(getUser, { user: "U0AAAAAAA" }));
  assert.deepEqual(
    sent.map(({ path, query }) => ({ path, query })),
    [
      { path: "/api/conversations.info", query: { channel: "C0AAAAAAA" } },
      { path: "/api/users.info", query: { user: "U0AAAAAAA" } },
    ]
  );
  assert.ok(conversation._tag === "Success" && person._tag === "Success");
  assert.equal(conversation.success.name, "releases");
  assert.equal(person.success.profile?.title, "Engineer");
});

await test("listing people without a limit still asks for one page, never the whole workspace", async () => {
  const { run, sent } = withSlack();
  await run(call(listUsers, {}));
  assert.deepEqual(sent[0]?.query, { limit: "100" });
});
