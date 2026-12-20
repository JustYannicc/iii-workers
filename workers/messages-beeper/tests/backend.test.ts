import assert from "node:assert/strict";

import { SignInRequired } from "connect/contracts";
import { withConnect } from "connect/testing";
import type { Sent } from "connect/testing";
import { Effect, Layer, Predicate } from "effect";
import { call, CurrentInvocation, serve } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import {
  BackendUnavailable,
  NotSupported,
  operationOf,
  Refused,
  ROUTE_LEAD,
} from "messages/backend";
import * as hub from "messages/contracts";
import { test } from "vitest";

import { attachmentId } from "../src/beeper.ts";
import * as c from "../src/contracts.ts";
import { functions } from "../src/functions.ts";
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
  };
};

test("lists accounts with the network's state in the model's words", async () => {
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

test("lists one account's chats, and filters through Beeper's chat search", async () => {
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

test("lists a chat's messages newest first, an attachment named by its message, never its address", async () => {
  const { run } = standIn();
  const result = await run(call(c.list, { chat: ROOM }));
  assert.ok(result._tag === "Success");
  const [newest, oldest] = result.success.messages;
  assert.equal(newest?.id, "m2");
  assert.equal(oldest?.id, "m1");
  assert.equal(newest?.attachments[0]?.id, attachmentId(ROOM, "m2", 0));
  assert.ok(!JSON.stringify(result.success).includes("mxc://"));
});

test("sends a file by uploading it first, and answers with the pending id", async () => {
  const { run, sent } = standIn();
  const result = await run(
    call(c.send, {
      account: "whatsapp",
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
      `/v1/chats/${encodeURIComponent(ROOM)}`,
      `/v1/chats/${encodeURIComponent(ROOM)}/messages`,
    ]
  );
  assert.deepEqual(sent[3]?.body, {
    attachment: {
      fileName: "a.png",
      mimeType: "image/png",
      uploadID: "upload-1",
    },
    replyToMessageID: "m1",
    text: "a caption",
  });
});

test("creates a group, renames and times out a chat, with the fields Beeper names", async () => {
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
    call(c.update, {
      account: "whatsapp",
      chat: ROOM,
      disappearing_seconds: 86_400,
      title: "Ada",
    })
  );
  assert.deepEqual(updated.sent.at(-1)?.body, {
    messageExpirySeconds: 86_400,
    title: "Ada",
  });
});

test("arranging a chat PATCHes only where it sits for the owner", async () => {
  const arranged = standIn();
  const result = await arranged.run(
    call(c.arrange, {
      account: "whatsapp",
      archived: true,
      chat: ROOM,
      muted: false,
      pinned: true,
    })
  );
  assert.ok(result._tag === "Success");
  assert.equal(arranged.sent.at(-1)?.method, "PATCH");
  assert.deepEqual(arranged.sent.at(-1)?.body, {
    isArchived: true,
    isMuted: false,
    isPinned: true,
  });
});

test("deletes for everyone unless told otherwise, and takes a reaction away by its key", async () => {
  const deleted = standIn();
  await deleted.run(
    call(c.remove, { account: "whatsapp", chat: ROOM, message: "m1" })
  );
  assert.deepEqual(deleted.sent.at(-1)?.query, { forEveryone: "true" });
  const unreacted = standIn();
  await unreacted.run(
    call(c.react, {
      account: "whatsapp",
      chat: ROOM,
      message: "m1",
      reaction: "👍",
      remove: true,
    })
  );
  assert.equal(unreacted.sent.at(-1)?.method, "DELETE");
  assert.ok(
    unreacted.sent
      .at(-1)
      ?.path.endsWith(`/reactions/${encodeURIComponent("👍")}`) === true
  );
});

test("an attachment's bytes come from the address in its message; a made-up id or a file too large is refused", async () => {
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

test("an account that needs a person says where to go, as BackendUnavailable", async () => {
  const { run } = standIn(
    new SignInRequired({
      account: "work",
      reason: "the key was refused",
      service: "beeper",
      sign_in_url: "http://127.0.0.1:3111/connect/start?service=beeper",
    })
  );
  const result = await run(call(c.accounts, {}));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof BackendUnavailable
  );
  assert.match(result.failure.reason, /127\.0\.0\.1:3111\/connect/u);
});

/** What Beeper's API cannot do, for a chat's network: the route that does it, or why nothing can. */
const ada = { id: "ada", name: "Ada" };
const refusals = [
  {
    route: "another_route",
    what: "adding a member",
    write: call(c.members, { account: "whatsapp", add: [ada], chat: ROOM }),
  },
  {
    route: "another_route",
    what: "a call on WhatsApp",
    write: call(c.call, { account: "whatsapp", chat: ROOM }),
  },
  {
    route: "another_route",
    what: "a call over SMS",
    write: call(c.call, { account: "gmessages", chat: SMS }),
  },
  {
    route: "another_route",
    what: "a location on WhatsApp",
    write: call(c.location, {
      account: "whatsapp",
      chat: ROOM,
      latitude: 47.3779,
      longitude: 8.5403,
    }),
  },
  {
    route: "another_route",
    what: "an admin on WhatsApp",
    write: call(c.admins, { account: "whatsapp", add: [ada], chat: ROOM }),
  },
  {
    route: "not_possible",
    what: "an admin over SMS",
    write: call(c.admins, {
      account: "gmessages",
      add: [{ id: "lin", name: "Lin" }],
      chat: SMS,
    }),
  },
  {
    route: "another_route",
    what: "a report",
    write: call(c.report, { account: "whatsapp", chat: ROOM }),
  },
  {
    route: "another_route",
    what: "a forward on WhatsApp",
    write: call(c.forward, {
      account: "gmessages",
      chat: ROOM,
      from_chat: SMS,
      message: "m1",
    }),
  },
] as const;
for (const each of refusals) {
  test(`${each.what} is refused, naming ${each.route === "another_route" ? "the route that does it" : "why nothing can"}`, async () => {
    const { run, sent } = standIn();
    const result = await run(each.write);
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NotSupported,
      JSON.stringify(result)
    );
    assert.equal(result.failure.route, each.route);
    assert.ok(result.failure.reason.startsWith(ROUTE_LEAD[each.route]));
    // At most the chat is read, to know its network; nothing is written.
    assert.ok(sent.every((one) => one.method === "GET"));
  });
}

test("a reminder takes the chat id as messages gave it, and refuses another backend's chat", async () => {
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

test("what a chat's network does not allow is refused before Beeper is asked to do it", async () => {
  const { run, sent } = standIn();
  const result = await run(
    call(c.edit, {
      account: "gmessages",
      chat: SMS,
      message: "m1",
      text: "fixed",
    })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof NotSupported
  );
  assert.equal(result.failure.route, "not_possible");
  assert.equal(result.failure.network, "Google Messages");
  assert.ok(result.failure.reason.startsWith(ROUTE_LEAD.not_possible));
  assert.ok(!sent.some((each) => each.method === "PUT"));
});

test("what Beeper cannot do is refused for the chat's network: another route where the network allows it", async () => {
  const onWhatsApp = await standIn().run(
    call(c.pin, {
      account: "whatsapp",
      chat: ROOM,
      message: "m1",
      pinned: true,
    })
  );
  assert.ok(
    onWhatsApp._tag === "Failure" && onWhatsApp.failure instanceof NotSupported
  );
  assert.equal(onWhatsApp.failure.route, "another_route");
  const onSms = await standIn().run(
    call(c.pin, {
      account: "gmessages",
      chat: SMS,
      message: "m1",
      pinned: true,
    })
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

/** One call of a function the hub calls, with an input it takes. */
interface HubCall {
  readonly call: Effect.Effect<unknown, unknown, IIIWorker>;
  readonly id: string;
}
const hubCall = <I, O, E>(spec: FunctionSpec<I, O, E>, input: I): HubCall => ({
  call: call(spec, input),
  id: spec.id,
});
const file = { base64: "AQID", file_name: "a.png", mime_type: "image/png" };
/** The reads the hub calls: each answers only the hub. */
const READS = [
  hubCall(c.accounts, {}),
  hubCall(c.chats, {}),
  hubCall(c.chat, { chat: ROOM }),
  hubCall(c.arrange, { account: "whatsapp", archived: true, chat: ROOM }),
  hubCall(c.markUnread, { account: "whatsapp", chat: ROOM }),
  hubCall(c.people, { account: "whatsapp", query: "Ada" }),
  hubCall(c.list, { chat: ROOM }),
  hubCall(c.search, { query: "dinner" }),
  hubCall(c.get, { chat: ROOM, message: "m1" }),
  hubCall(c.attachment, { attachment: "a1" }),
];

/**
 * A write others see, approved at the hub, and what it does when the hub calls it: `writes` asks
 * Beeper to do it, `refuses` answers NotSupported for what Beeper's API cannot do.
 */
interface SendCall extends HubCall {
  readonly answer: "writes" | "refuses";
}
const sendCall = <I, O, E>(
  spec: FunctionSpec<I, O, E>,
  input: I,
  answer: SendCall["answer"]
): SendCall => ({ ...hubCall(spec, input), answer });
const SENDS: readonly SendCall[] = [
  sendCall(c.start, { account: "whatsapp", person: ada }, "writes"),
  sendCall(
    c.create,
    { account: "whatsapp", people: [ada], title: "Dinner" },
    "writes"
  ),
  sendCall(
    c.update,
    { account: "whatsapp", chat: ROOM, title: "Dinner" },
    "writes"
  ),
  sendCall(c.markRead, { account: "whatsapp", chat: ROOM }, "writes"),
  sendCall(c.send, { account: "whatsapp", chat: ROOM, text: "x" }, "writes"),
  sendCall(
    c.edit,
    { account: "whatsapp", chat: ROOM, message: "m1", text: "x" },
    "writes"
  ),
  sendCall(
    c.remove,
    { account: "whatsapp", chat: ROOM, message: "m1" },
    "writes"
  ),
  sendCall(
    c.react,
    { account: "whatsapp", chat: ROOM, message: "m1", reaction: "👍" },
    "writes"
  ),
  sendCall(
    c.members,
    { account: "whatsapp", add: [ada], chat: ROOM },
    "refuses"
  ),
  sendCall(c.leave, { account: "whatsapp", chat: ROOM }, "refuses"),
  sendCall(
    c.block,
    { account: "whatsapp", blocked: true, person: ada },
    "refuses"
  ),
  sendCall(
    c.typing,
    { account: "whatsapp", chat: ROOM, typing: true },
    "refuses"
  ),
  sendCall(
    c.pin,
    { account: "whatsapp", chat: ROOM, message: "m1", pinned: true },
    "refuses"
  ),
  sendCall(
    c.poll,
    { account: "whatsapp", chat: ROOM, choices: ["a", "b"], question: "?" },
    "refuses"
  ),
  sendCall(c.profile, { account: "whatsapp", name: "Me" }, "refuses"),
  sendCall(c.call, { account: "whatsapp", chat: ROOM }, "refuses"),
  sendCall(c.story, { account: "whatsapp", attachment: file }, "refuses"),
  sendCall(
    c.location,
    { account: "whatsapp", chat: ROOM, latitude: 47.4, longitude: 8.5 },
    "refuses"
  ),
  sendCall(
    c.admins,
    { account: "whatsapp", add: [ada], chat: ROOM },
    "refuses"
  ),
  sendCall(c.report, { account: "gmessages", chat: ROOM }, "refuses"),
  sendCall(
    c.forward,
    { account: "gmessages", chat: SMS, from_chat: ROOM, message: "m1" },
    "refuses"
  ),
];

/** Every contract served, as the registry reads it. */
const specs = functions.map((each) => each.spec);

test("the tables hold every function the hub calls, and the sends are exactly the writes marked as sending, each approved at its hub function", () => {
  // Beside them: the person's reminders and the worker's own look.
  const own = new Set([c.remind.id, c.unremind.id, c.look.id]);
  assert.deepEqual(
    [...READS, ...SENDS].map((each) => each.id).toSorted(),
    specs
      .map((spec) => spec.id)
      .filter((id) => !own.has(id))
      .toSorted()
  );
  const sending = specs.filter((spec) => spec.onBehalf === "sends");
  assert.deepEqual(
    SENDS.map((each) => each.id).toSorted(),
    sending.map((spec) => spec.id).toSorted()
  );
  // Each names the hub function of the same operation, which asks the person itself.
  const hubs = new Map(
    Object.values(hub).flatMap((each) =>
      Predicate.hasProperty(each, "id") && Predicate.isString(each.id)
        ? [[each.id, each] as const]
        : []
    )
  );
  for (const spec of sending) {
    const approver = hubs.get(spec.approvedBy ?? "");
    assert.ok(approver !== undefined, spec.id);
    assert.equal(operationOf(approver), operationOf(spec), spec.id);
    assert.ok(
      Predicate.hasProperty(approver, "onBehalf") &&
        approver.onBehalf === "sends" &&
        !Predicate.hasProperty(approver, "approvedBy"),
      spec.id
    );
  }
  assert.ok(!specs.some((spec) => spec.id.endsWith("::describe")));
});

test("every read the hub calls answers only the hub: a call from anywhere else is refused, and nothing reaches Beeper", async () => {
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

test("every send answers the hub, which asked the person, and reaches Beeper's stand-in; any other caller is refused, and nothing reaches Beeper", async () => {
  const outcomes = await Promise.all(
    SENDS.flatMap((each) =>
      (["hub", "nowhere"] as const).map(async (from) => {
        const world = standIn();
        const result =
          from === "hub"
            ? await world.run(each.call)
            : await world.fromNowhere(each.call);
        return {
          answer: each.answer,
          from,
          id: each.id,
          result,
          sent: world.sent,
        };
      })
    )
  );
  for (const { answer, from, id, result, sent } of outcomes) {
    const what = `${id} from ${from}`;
    if (from === "nowhere") {
      assert.ok(
        result._tag === "Failure" && result.failure instanceof Refused,
        what
      );
      assert.match(result.failure.reason, /only the messages hub/u, what);
      assert.deepEqual(sent, [], what);
    } else if (answer === "writes") {
      assert.ok(
        result._tag === "Success",
        `${what}: ${JSON.stringify(result)}`
      );
      assert.ok(
        sent.some((one) => one.method !== "GET"),
        what
      );
    } else {
      assert.ok(
        result._tag === "Failure" && result.failure instanceof NotSupported,
        `${what}: ${JSON.stringify(result)}`
      );
      assert.ok(
        sent.every((one) => one.method === "GET"),
        what
      );
    }
  }
});

test("a chat now held by another account refuses the write", async () => {
  const { run, sent } = standIn();
  const input = { account: "signal", chat: ROOM, text: "sample" };
  const result = await run(call(c.send, input));
  assert.deepEqual(
    sent.map((each) => each.method),
    ["GET"]
  );
  assert.equal(result._tag, "Failure");
});
