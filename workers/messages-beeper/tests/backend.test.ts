import assert from "node:assert/strict";
import { test } from "node:test";

import { SignInRequired } from "connect/contracts";
import { withConnect } from "connect/testing";
import type { Sent } from "connect/testing";
import { Effect, Layer } from "effect";
import { call, CurrentInvocation, implement, serve } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import {
  BackendUnavailable,
  deliver,
  NotSupported,
  Refused,
} from "messages/backend";
import type { BackendEvent } from "messages/backend";

import { attachmentId } from "../src/beeper.ts";
import * as c from "../src/contracts.ts";
import { functions } from "../src/functions.ts";
import { service } from "../src/service.ts";
import { settings } from "../src/settings.ts";
import { message, ROOM, route, SMS } from "./stand-in.ts";

// The backend with connect standing in: what it asks connect to send, and what it makes of the
// answers. The answers come from the stand-in Beeper Desktop's routes. No engine, no connect, no
// Beeper, no token.
const delivered: (typeof BackendEvent.Type)[] = [];
const served = serve(
  ...functions,
  implement(deliver, ({ events }) => {
    delivered.push(...events);
    return Effect.succeed({ delivered: events.length });
  })
).pipe(
  Layer.provide(
    settings.of({ events: false, mostAttachmentMegabytes: 1, pollSeconds: 15 })
  )
);

type Reply = Parameters<typeof withConnect>[1];

/** The stand-in Beeper's answer to what connect was asked to send. */
const beeper = (sent: Sent) => {
  const url = new URL(`http://beeper${sent.path}`);
  for (const [key, value] of Object.entries(sent.query ?? {})) {
    url.searchParams.set(key, value);
  }
  const answer = route(sent.method, url);
  return "bytes" in answer
    ? {
        body: answer.bytes.toString("base64"),
        content_type: answer.type,
        status: answer.status,
      }
    : { body: answer.json, status: answer.status };
};

// The backend answers only the messages hub. Here the hub is the test worker, and each call is
// made from an invocation of the hub's, as the engine would name it.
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

const standIn = (answer: Reply = beeper) => {
  const connect = withConnect(served, answer, { service: service.service });
  return {
    ...connect,
    /** A call made outside any of the hub's invocations. */
    fromNowhere: connect.run,
    run: async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
      await connect.run(asHub(effect)),
  };
};

await test("lists accounts with the network's state in the model's words", async () => {
  const { run, sent } = standIn();
  const result = await run(call(c.accounts, {}));
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.accounts.map((each) => [each.id, each.network, each.status]),
    [
      ["whatsapp", "WhatsApp", "connected"],
      ["signal", "Signal", "needs_person"],
    ]
  );
  assert.deepEqual(sent[0], {
    method: "GET",
    path: "/v1/accounts",
    service: "beeper",
  });
});

await test("lists one account's chats, and filters through Beeper's chat search", async () => {
  const plain = standIn();
  const listed = await plain.run(call(c.chats, { account: "whatsapp" }));
  assert.ok(listed._tag === "Success");
  assert.deepEqual(plain.sent[0]?.query, {
    accountIDs: "whatsapp",
    limit: "25",
  });
  assert.deepEqual(
    listed.success.chats.map((each) => each.id),
    [ROOM]
  );
  const filtered = standIn();
  await filtered.run(
    call(c.chats, { inbox: "low_priority", kind: "direct", unread_only: true })
  );
  assert.equal(filtered.sent[0]?.path, "/v1/chats/search");
  assert.deepEqual(filtered.sent[0]?.query, {
    inbox: "low-priority",
    limit: "25",
    type: "single",
    unreadOnly: "true",
  });
});

await test("lists a chat's messages newest first, an attachment named by its message, never its address", async () => {
  const { run } = standIn();
  const result = await run(call(c.list, { chat: ROOM }));
  assert.ok(result._tag === "Success");
  const [newest, oldest] = result.success.messages;
  assert.equal(newest?.id, "m2");
  assert.equal(oldest?.id, "m1");
  assert.equal(newest?.attachments[0]?.id, attachmentId(ROOM, "m2", 0));
  assert.ok(!JSON.stringify(result.success).includes("mxc://"));
});

await test("sends a file by uploading it first, and answers with the pending id", async () => {
  const { run, sent } = standIn();
  const result = await run(
    call(c.send, {
      attachment: {
        base64: "AQID",
        file_name: "a.png",
        mime_type: "image/png",
      },
      chat: ROOM,
      reply_to: "m1",
      text: "a caption",
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { chat: ROOM, message: "pending-1" });
  // A reply first asks whether the chat's network allows replies.
  assert.deepEqual(
    sent.map((each) => each.path),
    [
      `/v1/chats/${encodeURIComponent(ROOM)}`,
      "/v1/assets/upload/base64",
      `/v1/chats/${encodeURIComponent(ROOM)}/messages`,
    ]
  );
  assert.deepEqual(sent[2]?.body, {
    attachment: {
      fileName: "a.png",
      mimeType: "image/png",
      uploadID: "upload-1",
    },
    replyToMessageID: "m1",
    text: "a caption",
  });
});

await test("creates a group, renames and times out a chat, with the fields Beeper names", async () => {
  const created = standIn();
  const group = await created.run(
    call(c.create, {
      account: "whatsapp",
      people: [
        { id: "ada", name: "Ada" },
        { id: "grace", name: "Grace" },
      ],
      title: "Dinner",
    })
  );
  assert.ok(group._tag === "Success");
  assert.deepEqual(created.sent[0]?.body, {
    accountID: "whatsapp",
    participantIDs: ["ada", "grace"],
    title: "Dinner",
    type: "group",
  });
  const updated = standIn();
  await updated.run(
    call(c.update, { chat: ROOM, disappearing_seconds: 86_400, title: "Ada" })
  );
  assert.deepEqual(updated.sent[0]?.body, {
    messageExpirySeconds: 86_400,
    title: "Ada",
  });
});

await test("deletes for everyone unless told otherwise, and takes a reaction away by its key", async () => {
  const deleted = standIn();
  await deleted.run(call(c.remove, { chat: ROOM, message: "m1" }));
  assert.deepEqual(deleted.sent.at(-1)?.query, { forEveryone: "true" });
  const unreacted = standIn();
  await unreacted.run(
    call(c.react, { chat: ROOM, message: "m1", reaction: "👍", remove: true })
  );
  assert.equal(unreacted.sent.at(-1)?.method, "DELETE");
  assert.ok(
    unreacted.sent
      .at(-1)
      ?.path.endsWith(`/reactions/${encodeURIComponent("👍")}`) === true
  );
});

await test("an attachment's bytes come from the address in its message; a made-up id or a file too large is refused", async () => {
  const photo = attachmentId(ROOM, "m2", 0);
  const fetched = standIn();
  const result = await fetched.run(call(c.attachment, { attachment: photo }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    attachment: photo,
    base64: "AQIDBA==",
    mime_type: "image/jpeg",
    size_bytes: 4,
  });
  assert.deepEqual(
    fetched.sent.map((each) => [each.path, each.query]),
    [
      [`/v1/chats/${encodeURIComponent(ROOM)}/messages/m2`, undefined],
      ["/v1/assets/serve", { url: "mxc://beeper.com/photo" }],
    ]
  );
  const tooLarge = await standIn().run(
    call(c.attachment, { attachment: photo, most_bytes: 3 })
  );
  assert.ok(tooLarge._tag === "Failure" && tooLarge.failure instanceof Refused);
  const madeUp = standIn();
  const refused = await madeUp.run(
    call(c.attachment, { attachment: "file:///etc/hosts" })
  );
  assert.ok(refused._tag === "Failure" && refused.failure instanceof Refused);
  assert.deepEqual(madeUp.sent, []);
});

await test("an account that needs a person says where to go, as BackendUnavailable", async () => {
  const { run } = standIn(
    new SignInRequired({
      account: "work",
      reason: "the key was refused",
      service: "beeper",
      sign_in_url: "http://127.0.0.1:3111/connect",
    })
  );
  const result = await run(call(c.accounts, {}));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof BackendUnavailable
  );
  assert.match(result.failure.reason, /127\.0\.0\.1:3111\/connect/u);
});

await test("what Beeper's API cannot do refuses, saying whether another route could", async () => {
  const members = await standIn().run(
    call(c.members, { add: [{ id: "grace", name: "Grace" }], chat: ROOM })
  );
  assert.ok(
    members._tag === "Failure" && members.failure instanceof NotSupported
  );
  assert.equal(members.failure.route, "another_route");
  const called = await standIn().run(call(c.call, { chat: ROOM }));
  assert.ok(
    called._tag === "Failure" && called.failure instanceof NotSupported
  );
  assert.equal(called.failure.route, "not_possible");
});

await test("a reminder takes the chat id as messages gave it, and refuses another backend's chat", async () => {
  const set = standIn();
  await set.run(
    call(c.remind, {
      at: "2026-12-12T09:00:00+01:00",
      chat: `beeper:${ROOM}`,
      dismiss_on_reply: true,
    })
  );
  assert.equal(
    set.sent[0]?.path,
    `/v1/chats/${encodeURIComponent(ROOM)}/reminders`
  );
  const foreign = standIn();
  const refused = await foreign.run(
    call(c.remind, { at: "2026-12-12T09:00:00+01:00", chat: "telegram:42" })
  );
  assert.ok(refused._tag === "Failure" && refused.failure instanceof Refused);
  assert.deepEqual(foreign.sent, []);
});

await test("a look hands each new message to the hub once, with its network", async () => {
  delivered.length = 0;
  const fresh = message("n1", "a private hello", new Date().toISOString());
  const answer = (sent: Sent) =>
    sent.path === "/v1/messages/search"
      ? {
          body: {
            hasMore: false,
            items: [fresh],
            newestCursor: null,
            oldestCursor: null,
          },
          status: 200,
        }
      : beeper(sent);
  const { run, sent } = standIn(answer);
  const result = await run(
    Effect.gen(function* twice() {
      const first = yield* call(c.look, {});
      const second = yield* call(c.look, {});
      return [first.new, second.new];
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, [1, 0]);
  assert.deepEqual(
    delivered.map((each) => [each.kind, each.message_id, each.network]),
    [["new", "n1", "WhatsApp"]]
  );
  const search = sent.find((each) => each.path === "/v1/messages/search");
  assert.equal(search?.query?.excludeLowPriority, "false");
  assert.ok(search?.query?.dateAfter !== undefined);
});

await test("what a chat's network does not allow is refused before Beeper is asked to do it", async () => {
  const { run, sent } = standIn();
  const result = await run(
    call(c.edit, { chat: SMS, message: "m1", text: "fixed" })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof NotSupported
  );
  assert.equal(result.failure.route, "not_possible");
  assert.match(result.failure.reason, /Google Messages/u);
  assert.ok(!sent.some((each) => each.method === "PUT"));
});

await test("what Beeper cannot do is refused for the chat's network: another route where the network allows it", async () => {
  const onWhatsApp = await standIn().run(
    call(c.pin, { chat: ROOM, message: "m1", pinned: true })
  );
  assert.ok(
    onWhatsApp._tag === "Failure" && onWhatsApp.failure instanceof NotSupported
  );
  assert.equal(onWhatsApp.failure.route, "another_route");
  const onSms = await standIn().run(
    call(c.pin, { chat: SMS, message: "m1", pinned: true })
  );
  assert.ok(onSms._tag === "Failure" && onSms.failure instanceof NotSupported);
  assert.equal(onSms.failure.route, "not_possible");
  const story = await standIn().run(
    call(c.story, {
      account: "whatsapp",
      attachment: {
        base64: "AQID",
        file_name: "a.jpg",
        mime_type: "image/jpeg",
      },
    })
  );
  assert.ok(story._tag === "Failure" && story.failure instanceof NotSupported);
  assert.equal(story.failure.route, "not_possible");
});

await test("a backend function answers only the messages hub: a call from anywhere else is refused, and nothing is sent", async () => {
  const { fromNowhere, sent } = standIn();
  const result = await fromNowhere(call(c.send, { chat: ROOM, text: "x" }));
  assert.ok(result._tag === "Failure" && result.failure instanceof Refused);
  assert.match(result.failure.reason, /only the messages hub/u);
  assert.deepEqual(sent, []);
});
