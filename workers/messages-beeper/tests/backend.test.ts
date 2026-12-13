import assert from "node:assert/strict";
import { test } from "node:test";

import { SignInRequired } from "connect/contracts";
import { withConnect } from "connect/testing";
import type { Sent } from "connect/testing";
import { Effect, Layer } from "effect";
import type { EvlogLogger } from "evlog/effect";
import { withLogger } from "evlog/effect";
import { call, CurrentInvocation, serve } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import {
  BackendUnavailable,
  NotSupported,
  Refused,
  ROUTE_LEAD,
} from "messages/backend";
import { NeedsPersonApproval } from "person-approval/contract";

import { attachmentId } from "../src/beeper.ts";
import { createGroup, updateChat } from "../src/chats.ts";
import * as c from "../src/contracts.ts";
import { functions } from "../src/functions.ts";
import {
  deleteMessage,
  editMessage,
  reactToMessage,
  sendMessage,
} from "../src/history.ts";
import { refused as refusedWork } from "../src/refusals.ts";
import { service } from "../src/service.ts";
import { settings } from "../src/settings.ts";
import { ROOM, route, SMS } from "./stand-in.ts";

// The backend with connect standing in: what it asks connect to send, and what it makes of the
// answers. The answers come from the stand-in Beeper Desktop's routes. No engine, no connect, no
// Beeper, no token.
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
    /**
     * A write's work below its two guards (the person's approval, then the hub), which refuse
     * every call today: the function its handler runs after both, as one unit of work.
     */
    work: async <A, E>(effect: Effect.Effect<A, E, IIIWorker | EvlogLogger>) =>
      await connect.run(effect.pipe(withLogger("work"))),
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
  const { sent, work } = standIn();
  const result = await work(
    sendMessage({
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
  const group = await created.work(
    createGroup({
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
  await updated.work(
    updateChat({ chat: ROOM, disappearing_seconds: 86_400, title: "Ada" })
  );
  assert.deepEqual(updated.sent[0]?.body, {
    messageExpirySeconds: 86_400,
    title: "Ada",
  });
});

await test("arranging a chat PATCHes only where it sits for the owner", async () => {
  const arranged = standIn();
  const result = await arranged.run(
    call(c.arrange, { archived: true, chat: ROOM, muted: false, pinned: true })
  );
  assert.ok(result._tag === "Success");
  assert.equal(arranged.sent[0]?.method, "PATCH");
  assert.deepEqual(arranged.sent[0]?.body, {
    isArchived: true,
    isMuted: false,
    isPinned: true,
  });
});

await test("deletes for everyone unless told otherwise, and takes a reaction away by its key", async () => {
  const deleted = standIn();
  await deleted.work(deleteMessage({ chat: ROOM, message: "m1" }));
  assert.deepEqual(deleted.sent.at(-1)?.query, { forEveryone: "true" });
  const unreacted = standIn();
  await unreacted.work(
    reactToMessage({ chat: ROOM, message: "m1", reaction: "👍", remove: true })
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

/** What Beeper's API cannot do, for a chat's network: the route that does it, or why nothing can. */
const refusals = [
  {
    route: "another_route",
    what: "adding a member",
    write: refusedWork.members(),
  },
  {
    route: "another_route",
    what: "a call on WhatsApp",
    write: refusedWork.call({ chat: ROOM }),
  },
  {
    route: "another_route",
    what: "a call over SMS",
    write: refusedWork.call({ chat: SMS }),
  },
  {
    route: "another_route",
    what: "a location on WhatsApp",
    write: refusedWork.location({
      chat: ROOM,
      latitude: 47.3779,
      longitude: 8.5403,
    }),
  },
  {
    route: "another_route",
    what: "an admin on WhatsApp",
    write: refusedWork.admins({
      add: [{ id: "ada", name: "Ada" }],
      chat: ROOM,
    }),
  },
  {
    route: "not_possible",
    what: "an admin over SMS",
    write: refusedWork.admins({ add: [{ id: "lin", name: "Lin" }], chat: SMS }),
  },
  {
    route: "another_route",
    what: "a report",
    write: refusedWork.report(),
  },
  {
    route: "another_route",
    what: "a forward on WhatsApp",
    write: refusedWork.forward({ chat: ROOM, from_chat: SMS, message: "m1" }),
  },
] as const;
await Promise.all(
  refusals.map(async (each) => {
    await test(`${each.what} is refused, naming ${each.route === "another_route" ? "the route that does it" : "why nothing can"}`, async () => {
      const { sent, work } = standIn();
      const result = await work(each.write);
      assert.ok(
        result._tag === "Failure" && result.failure instanceof NotSupported,
        JSON.stringify(result)
      );
      assert.equal(result.failure.route, each.route);
      assert.ok(result.failure.reason.startsWith(ROUTE_LEAD[each.route]));
      // At most the chat is read, to know its network; nothing is written.
      assert.ok(sent.every((one) => one.method === "GET"));
    });
  })
);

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

await test("what a chat's network does not allow is refused before Beeper is asked to do it", async () => {
  const { sent, work } = standIn();
  const result = await work(
    editMessage({ chat: SMS, message: "m1", text: "fixed" })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof NotSupported
  );
  assert.equal(result.failure.route, "not_possible");
  assert.equal(result.failure.network, "Google Messages");
  assert.ok(result.failure.reason.startsWith(ROUTE_LEAD.not_possible));
  assert.ok(!sent.some((each) => each.method === "PUT"));
});

await test("what Beeper cannot do is refused for the chat's network: another route where the network allows it", async () => {
  const onWhatsApp = await standIn().work(
    refusedWork.pin({ chat: ROOM, message: "m1", pinned: true })
  );
  assert.ok(
    onWhatsApp._tag === "Failure" && onWhatsApp.failure instanceof NotSupported
  );
  assert.equal(onWhatsApp.failure.route, "another_route");
  const onSms = await standIn().work(
    refusedWork.pin({ chat: SMS, message: "m1", pinned: true })
  );
  assert.ok(onSms._tag === "Failure" && onSms.failure instanceof NotSupported);
  assert.equal(onSms.failure.route, "not_possible");
  const story = await standIn().work(
    refusedWork.story({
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

/** One call of a function the hub calls, with an input it takes. */
interface HubCall {
  readonly call: Effect.Effect<unknown, unknown, IIIWorker>;
  readonly id: string;
}
const hubCall = <I, O, E>(spec: FunctionSpec<I, O, E>, input: I): HubCall => ({
  call: call(spec, input),
  id: spec.id,
});
const ada = { id: "ada", name: "Ada" };
const file = { base64: "AQID", file_name: "a.png", mime_type: "image/png" };
/** The reads the hub calls: each answers only the hub. */
const READS = [
  hubCall(c.accounts, {}),
  hubCall(c.chats, {}),
  hubCall(c.chat, { chat: ROOM }),
  hubCall(c.arrange, { archived: true, chat: ROOM }),
  hubCall(c.markUnread, { chat: ROOM }),
  hubCall(c.people, { account: "whatsapp", query: "Ada" }),
  hubCall(c.list, { chat: ROOM }),
  hubCall(c.search, { query: "dinner" }),
  hubCall(c.get, { chat: ROOM, message: "m1" }),
  hubCall(c.attachment, { attachment: "a1" }),
];

/** The writes others see: each asks the person's approval before anything else. */
const SENDS = [
  hubCall(c.start, { account: "whatsapp", person: ada }),
  hubCall(c.create, { account: "whatsapp", people: [ada], title: "Dinner" }),
  hubCall(c.update, { chat: ROOM, title: "Dinner" }),
  hubCall(c.markRead, { chat: ROOM }),
  hubCall(c.send, { chat: ROOM, text: "x" }),
  hubCall(c.edit, { chat: ROOM, message: "m1", text: "x" }),
  hubCall(c.remove, { chat: ROOM, message: "m1" }),
  hubCall(c.react, { chat: ROOM, message: "m1", reaction: "👍" }),
  hubCall(c.members, { add: [ada], chat: ROOM }),
  hubCall(c.leave, { chat: ROOM }),
  hubCall(c.block, { account: "whatsapp", blocked: true, person: ada }),
  hubCall(c.typing, { chat: ROOM, typing: true }),
  hubCall(c.pin, { chat: ROOM, message: "m1", pinned: true }),
  hubCall(c.poll, { chat: ROOM, choices: ["a", "b"], question: "?" }),
  hubCall(c.profile, { account: "whatsapp", name: "Me" }),
  hubCall(c.call, { chat: ROOM }),
  hubCall(c.story, { account: "whatsapp", attachment: file }),
  hubCall(c.location, { chat: ROOM, latitude: 47.4, longitude: 8.5 }),
  hubCall(c.admins, { add: [ada], chat: ROOM }),
  hubCall(c.report, { chat: ROOM }),
  hubCall(c.forward, { chat: SMS, from_chat: ROOM, message: "m1" }),
];

/** Every contract served, as the registry reads it. */
const specs = functions.map((each) => each.spec);

await test("the tables hold every function the hub calls, and the sends are exactly the writes marked as sending", () => {
  // Beside them: the person's reminders, the worker's own look, and the sends' describe lines.
  const own = new Set([c.remind.id, c.unremind.id, c.look.id]);
  assert.deepEqual(
    [...READS, ...SENDS].map((each) => each.id).toSorted(),
    specs
      .map((spec) => spec.id)
      .filter((id) => !own.has(id) && !id.endsWith("::describe"))
      .toSorted()
  );
  assert.deepEqual(
    SENDS.map((each) => each.id).toSorted(),
    specs
      .filter((spec) => spec.onBehalf === "sends")
      .map((spec) => spec.id)
      .toSorted()
  );
  assert.deepEqual(
    specs
      .filter((spec) => spec.id.endsWith("::describe"))
      .map((spec) => spec.id)
      .toSorted(),
    SENDS.map((each) => `${each.id}::describe`).toSorted()
  );
});

await test("every read the hub calls answers only the hub: a call from anywhere else is refused, and nothing reaches Beeper", async () => {
  // Each on its own stand-in, so what one sent cannot hide in another's.
  const outcomes = await Promise.all(
    READS.map(async (each) => {
      const world = standIn();
      const result = await world.fromNowhere(each.call);
      return { id: each.id, result, sent: world.sent };
    })
  );
  for (const { id, result, sent } of outcomes) {
    assert.ok(
      result._tag === "Failure" && result.failure instanceof Refused,
      id
    );
    assert.match(result.failure.reason, /only the messages hub/u, id);
    assert.deepEqual(sent, [], id);
  }
});

await test("every send asks the person's approval first, so today it refuses the hub and everyone else, and nothing reaches Beeper", async () => {
  const outcomes = await Promise.all(
    SENDS.flatMap((each) =>
      (["hub", "nowhere"] as const).map(async (from) => {
        const world = standIn();
        const result =
          from === "hub"
            ? await world.run(each.call)
            : await world.fromNowhere(each.call);
        return { from, id: each.id, result, sent: world.sent };
      })
    )
  );
  for (const { from, id, result, sent } of outcomes) {
    const what = `${id} from ${from}`;
    assert.ok(
      result._tag === "Failure" &&
        result.failure instanceof NeedsPersonApproval,
      what
    );
    assert.equal(result.failure.reason, "not_through_harness", what);
    assert.deepEqual(sent, [], what);
  }
});

await test("a send's describe line names what it does and the ids the call names", async () => {
  const { run } = standIn();
  const lines = await run(
    Effect.all([
      call(c.describeSend, { arguments: { chat: ROOM, text: "x" } }),
      call(c.describeForward, {
        arguments: { chat: SMS, from_chat: ROOM, message: "m1" },
      }),
      call(c.describeProfile, {
        arguments: { account: "whatsapp", name: "Me" },
      }),
    ])
  );
  assert.ok(lines._tag === "Success", JSON.stringify(lines));
  assert.deepEqual(
    lines.success.map((each) => each.summary),
    [
      `Sends a message through beeper: chat ${ROOM}`,
      `Forwards a message to another chat through beeper: chat ${SMS}, from chat ${ROOM}, message m1`,
      "Changes the owner's profile through beeper: account whatsapp",
    ]
  );
});
