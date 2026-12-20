// Where each function whose path is a template sends its request, as connect fills the template:
// the exact method, path and query, through connect's stand-in. Beeper's chat ids hold `!` and
// `:` (`!` needs no encoding, `:` goes as `%3A`), each in one segment, as are message ids,
// reactions and account ids, a `/` in one going as `%2F`.
import assert from "node:assert/strict";

import { wentTo, withConnect } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import { Effect, Layer } from "effect";
import { call, CurrentInvocation, serve } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import { attachmentId } from "../src/beeper.ts";
import * as c from "../src/contracts.ts";
import { functions } from "../src/functions.ts";
import { service } from "../src/service.ts";
import { settings } from "../src/settings.ts";
import { message } from "./stand-in.ts";

const served = serve(...functions).pipe(
  Layer.provide(
    settings.of({
      events: false,
      mostAttachmentMegabytes: 1,
      mostWaiting: 100,
      pollSeconds: 15,
      raiseAttempts: 5,
      raisesPerLook: 25,
    })
  )
);

// The backend answers only the messages hub: each call is made from one of the hub's invocations.
process.env.MESSAGES_HUB_WORKER = "test-worker";
const asHub = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.provideService(CurrentInvocation, {
      caller: undefined,
      functionId: "messages::send",
      invocationId: "hub-call",
      within: undefined,
    })
  );

const CHAT = "!abc:beeper.com";
const AT_CHAT = "/v1/chats/!abc%3Abeeper.com";
const MESSAGE = "$ev/1+2 a@b";
const AT_MESSAGE = `${AT_CHAT}/messages/%24ev%2F1%2B2%20a%40b`;
const SRC = "mxc://beeper.com/photo";

const held = {
  ...message(
    MESSAGE,
    "see you at eight",
    new Date(Date.now() + 60_000).toISOString()
  ),
  attachments: [
    { fileName: "photo.jpg", mimeType: "image/jpeg", srcURL: SRC, type: "img" },
  ],
  chatID: CHAT,
};
const chatBody = {
  accountID: "whatsapp",
  id: CHAT,
  network: "WhatsApp",
  participants: { items: [], total: 2 },
  title: "Ada",
  type: "single",
  unreadCount: 0,
};

// As Beeper Desktop answers: the chat, the message (with one file), a page of search, a sent
// message, the file, or a plain success.
const beeper = (sent: Sent): Answer => {
  if (sent.method === "GET" && sent.path === AT_CHAT) {
    return { body: chatBody, status: 200 };
  }
  if (sent.method === "GET" && sent.path === AT_MESSAGE) {
    return { body: held, status: 200 };
  }
  if (sent.path === "/v1/messages/search") {
    const items = [held];
    return {
      body: { hasMore: false, items, newestCursor: null, oldestCursor: null },
      status: 200,
    };
  }
  if (sent.method === "POST" && sent.path === `${AT_CHAT}/messages`) {
    return { body: { chatID: CHAT, pendingMessageID: "p1" }, status: 200 };
  }
  if (sent.path === "/v1/assets/serve") {
    return { body: "AQID", content_type: "image/jpeg", status: 200 };
  }
  return { body: { success: true }, status: 200 };
};

type Call = Effect.Effect<unknown, unknown, IIIWorker>;

const cases: readonly (readonly [string, Call, readonly string[]])[] = [
  [
    "getting a chat",
    call(c.chat, { chat: CHAT }),
    [`GET ${AT_CHAT}?maxParticipantCount=50`],
  ],
  [
    "updating a chat",
    call(c.update, { account: "whatsapp", chat: CHAT, title: "Q3 plan/draft" }),
    [`GET ${AT_CHAT}?maxParticipantCount=1`, `PATCH ${AT_CHAT}`],
  ],
  [
    "arranging a chat",
    call(c.arrange, { account: "whatsapp", chat: CHAT, pinned: true }),
    [`GET ${AT_CHAT}?maxParticipantCount=1`, `PATCH ${AT_CHAT}`],
  ],
  [
    "marking a chat read",
    call(c.markRead, { account: "whatsapp", chat: CHAT }),
    [`GET ${AT_CHAT}?maxParticipantCount=1`, `POST ${AT_CHAT}/read`],
  ],
  [
    "marking a chat read up to a message",
    call(c.markRead, { account: "whatsapp", chat: CHAT, message: MESSAGE }),
    [`GET ${AT_CHAT}?maxParticipantCount=1`, `POST ${AT_CHAT}/read`],
  ],
  [
    "marking a chat unread",
    call(c.markUnread, { account: "whatsapp", chat: CHAT }),
    [`GET ${AT_CHAT}?maxParticipantCount=1`, `POST ${AT_CHAT}/unread`],
  ],
  [
    "searching an account's people",
    call(c.people, {
      account: "local whatsapp/ba+1@x",
      query: "a.b+c@example.com",
    }),
    [
      "GET /v1/accounts/local%20whatsapp%2Fba%2B1%40x/contacts?query=a.b%2Bc%40example.com",
    ],
  ],
  [
    "setting a reminder on a chat named as messages names it",
    call(c.remind, { at: "2026-12-14T09:00:00+01:00", chat: `beeper:${CHAT}` }),
    [`POST ${AT_CHAT}/reminders`],
  ],
  [
    "setting a reminder on a chat named as Beeper names it",
    call(c.remind, { at: "2026-12-14T09:00:00+01:00", chat: CHAT }),
    [`POST ${AT_CHAT}/reminders`],
  ],
  [
    "clearing a reminder",
    call(c.unremind, { chat: `beeper:${CHAT}` }),
    [`DELETE ${AT_CHAT}/reminders`],
  ],
  [
    "listing a chat's messages",
    call(c.list, { chat: CHAT }),
    [`GET ${AT_CHAT}/messages`],
  ],
  [
    "listing a chat's newer messages after a cursor",
    call(c.list, { chat: CHAT, cursor: "c 1/+", direction: "newer" }),
    [`GET ${AT_CHAT}/messages?cursor=c+1%2F%2B&direction=after`],
  ],
  [
    "getting a message",
    call(c.get, { chat: CHAT, message: MESSAGE }),
    [`GET ${AT_MESSAGE}`],
  ],
  [
    "sending a message",
    call(c.send, { account: "whatsapp", chat: CHAT, text: "Q3 plan/draft" }),
    [`GET ${AT_CHAT}?maxParticipantCount=1`, `POST ${AT_CHAT}/messages`],
  ],
  [
    "sending a reply, after reading what the chat allows",
    call(c.send, {
      account: "whatsapp",
      chat: CHAT,
      reply_to: MESSAGE,
      text: "yes",
    }),
    [`GET ${AT_CHAT}?maxParticipantCount=1`, `POST ${AT_CHAT}/messages`],
  ],
  [
    "editing a message",
    call(c.edit, {
      account: "whatsapp",
      chat: CHAT,
      message: MESSAGE,
      text: "Q3 plan/draft",
    }),
    [`GET ${AT_CHAT}?maxParticipantCount=1`, `PUT ${AT_MESSAGE}`],
  ],
  [
    "deleting a message",
    call(c.remove, { account: "whatsapp", chat: CHAT, message: MESSAGE }),
    [
      `GET ${AT_CHAT}?maxParticipantCount=1`,
      `DELETE ${AT_MESSAGE}?forEveryone=true`,
    ],
  ],
  [
    "reacting to a message",
    call(c.react, {
      account: "whatsapp",
      chat: CHAT,
      message: MESSAGE,
      reaction: "👍",
    }),
    [`GET ${AT_CHAT}?maxParticipantCount=1`, `POST ${AT_MESSAGE}/reactions`],
  ],
  [
    "taking a reaction away",
    call(c.react, {
      account: "whatsapp",
      chat: CHAT,
      message: MESSAGE,
      reaction: "👍",
      remove: true,
    }),
    [
      `GET ${AT_CHAT}?maxParticipantCount=1`,
      `DELETE ${AT_MESSAGE}/reactions/%F0%9F%91%8D`,
    ],
  ],
  [
    "fetching an attachment, from the message read again",
    call(c.attachment, { attachment: attachmentId(CHAT, MESSAGE, 0) }),
    [
      `GET ${AT_MESSAGE}`,
      "GET /v1/assets/serve?url=mxc%3A%2F%2Fbeeper.com%2Fphoto",
    ],
  ],
  [
    "refusing admins for the chat's network",
    call(c.admins, { account: "whatsapp", chat: CHAT }),
    [`GET ${AT_CHAT}?maxParticipantCount=1`],
  ],
  [
    "refusing a call for the chat's network",
    call(c.call, { account: "whatsapp", chat: CHAT }),
    [`GET ${AT_CHAT}?maxParticipantCount=1`],
  ],
  [
    "refusing a forward for the chat's network",
    call(c.forward, {
      account: "whatsapp",
      chat: CHAT,
      from_chat: "!other:beeper.com",
      message: MESSAGE,
    }),
    [`GET ${AT_CHAT}?maxParticipantCount=1`],
  ],
  [
    "refusing a location for the chat's network",
    call(c.location, {
      account: "whatsapp",
      chat: CHAT,
      latitude: 1,
      longitude: 2,
    }),
    [`GET ${AT_CHAT}?maxParticipantCount=1`],
  ],
  [
    "refusing a pin for the chat's network",
    call(c.pin, {
      account: "whatsapp",
      chat: CHAT,
      message: MESSAGE,
      pinned: true,
    }),
    [`GET ${AT_CHAT}?maxParticipantCount=1`],
  ],
  [
    "refusing a poll for the chat's network",
    call(c.poll, {
      account: "whatsapp",
      chat: CHAT,
      choices: ["a", "b"],
      question: "Q3 plan/draft?",
    }),
    [`GET ${AT_CHAT}?maxParticipantCount=1`],
  ],
];

for (const [name, effect, expected] of cases) {
  test(`${name} sends ${expected.join(", ")}`, async () => {
    const { run, sent } = withConnect(served, beeper, {
      service: service.service,
    });
    await run(asHub(effect));
    assert.deepEqual(sent.map(wentTo), expected);
  });
}

// A look reads the chat of each new message for its network. Its search asks within the times
// the clock gives, so that request is left out; the first look only records where it starts.
test("a look asks for a new message's chat", async () => {
  const { run, sent } = withConnect(served, beeper, {
    service: service.service,
  });
  await run(Effect.andThen(call(c.look, {}), call(c.look, {})));
  assert.deepEqual(
    sent
      .map(wentTo)
      .filter((line) => !line.startsWith("GET /v1/messages/search?")),
    [`GET ${AT_CHAT}?maxParticipantCount=1`]
  );
});
