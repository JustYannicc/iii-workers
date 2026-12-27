// An edit or a deletion is sent only where the network carries it to everybody, and to that message
// alone. The homeserver takes both in any case and would say they were done.
import assert from "node:assert/strict";

import { call } from "iii-effect";
import { test } from "vitest";

import * as c from "../src/contracts.ts";
import { bridge, LOGIN, PHONE } from "./bridge.ts";
import { ALICE, ROOM, SERVER } from "./homeserver.ts";
import { BRIDGE_SECRET, world } from "./world.ts";
import type { World } from "./world.ts";

const SIGNAL = "aaaaaaaa-0000-4000-8000-111111111111";
const CONNECTED = { state_event: "CONNECTED" };
const LOGINS = { signal: SIGNAL, whatsapp: LOGIN };
type Network = keyof typeof LOGINS;
const text = (body: string) => ({ body, msgtype: "m.text" });
const photo = {
  body: "a.jpg",
  info: { mimetype: "image/jpeg" },
  msgtype: "m.image",
  url: `mxc://${SERVER}/a`,
};

/** A chat of `network` with a message of the account's, sent at `at`. */
const chatOn = async (network: Network, at = Date.now()) => {
  const second = bridge(BRIDGE_SECRET);
  second.logins.push({ id: SIGNAL, name: "+41790000010", state: CONNECTED });
  const w = await world({ secondBridge: second.handle });
  w.wa.logins.push({ id: LOGIN, name: PHONE, state: CONNECTED });
  const login = LOGINS[network];
  await w.keep("personal", login, network);
  w.hs.setPortal(ROOM, network, login);
  const me = `@${network}_${login}:${SERVER}`;
  const { event_id: message } = w.hs.arriveAt(at, ROOM, me, text("hello"));
  return {
    at,
    me,
    message,
    target: { chat: ROOM, account: `${network}:${login}` },
    w,
  };
};

const writes = (w: World) =>
  w.hs.recorded.filter((each) => each.method !== "GET").length;

/** How an edit and then a deletion of `message` end, and that a refused one sent nothing. */
const changing = async (
  { target, w }: Awaited<ReturnType<typeof chatOn>>,
  message: string
) => {
  const ends: string[] = [];
  for (const asked of [
    call(c.edit, { ...target, message, text: "new" }),
    call(c.remove, { ...target, message }),
  ]) {
    const before = writes(w);
    // oxlint-disable-next-line no-await-in-loop -- they share one homeserver.
    const result = await w.run<unknown, unknown>(asked);
    const sent = writes(w) - before;
    assert.equal(sent, result._tag === "Success" ? 1 : 0);
    ends.push(
      result._tag === "Success" ? "sent" : JSON.stringify(result.failure)
    );
  }
  const [edit = "", removal = ""] = ends;
  return { edit, removal };
};

test("where a room says that the network carries both, both are sent", async () => {
  const chat = await chatOn("whatsapp");
  chat.w.hs.features(ROOM, {
    delete: 2,
    delete_max_age: 172_800,
    edit: 2,
    edit_max_age: 900,
  });
  assert.deepEqual(await changing(chat, chat.message), {
    edit: "sent",
    removal: "sent",
  });
});

test("a room whose bridge says nothing of it is not held to it", async () => {
  const chat = await chatOn("whatsapp", Date.UTC(2020, 0));
  assert.deepEqual(await changing(chat, chat.message), {
    edit: "sent",
    removal: "sent",
  });
});

for (const features of [
  { delete: -2, delete_for_me: true, edit: -2 },
  { delete: -1, edit: -1 },
  { delete_for_me: true },
]) {
  test(`a chat that says ${JSON.stringify(features)} gets neither, since the others would keep the message as it was`, async () => {
    const chat = await chatOn("whatsapp");
    chat.w.hs.features(ROOM, { delete: 2, edit: 2 });
    // The newest counts.
    chat.w.hs.features(ROOM, features);
    const { edit, removal } = await changing(chat, chat.message);
    assert.match(edit, /"NotSupported".*changes no message once it is sent/u);
    assert.match(
      removal,
      /"NotSupported".*does not delete a message for everyone/u
    );
  });
}

test("what a sync gives of it in the timeline counts, and not in the state beside it", async () => {
  const chat = await chatOn("whatsapp");
  chat.w.hs.features(ROOM, { delete: 2, edit: 2 });
  chat.w.hs.features(ROOM, { delete: -2, edit: -2 }, chat.w.hs.timeline);
  const { edit, removal } = await changing(chat, chat.message);
  assert.match(edit, /changes no message once it is sent/u);
  assert.match(removal, /does not delete a message for everyone/u);
});

test("what the worker cannot read of it lets neither through", async () => {
  const chat = await chatOn("whatsapp");
  chat.w.hs.features(ROOM, { delete: 2, edit: 2, edit_max_count: 1.5 });
  const { edit, removal } = await changing(chat, chat.message);
  assert.match(edit, /"Refused".*in a shape this version does not know/u);
  assert.match(removal, /"Refused".*in a shape this version does not know/u);
});

test("a text the network would cut is no edit it takes", async () => {
  const chat = await chatOn("whatsapp");
  chat.w.hs.features(ROOM, { delete: 2, edit: 2, max_text_length: 10 });
  const edit = async (words: string) =>
    await chat.w.run(
      call(c.edit, { ...chat.target, message: chat.message, text: words })
    );
  const long = await edit("12345678901");
  assert.match(
    JSON.stringify(long),
    /"NotSupported".*takes 10 characters at most/u
  );
  const fits = await edit("1234567890");
  assert.equal(fits._tag, "Success");
});

test("Telegram's poll and game are known by how its bridge writes them", async () => {
  const chat = await chatOn("whatsapp");
  for (const [body, plain] of [
    ["Poll: Lunch?\n1. Yes\n2. No\nOpen the Telegram app to vote.", false],
    ["Game: Chess. Open the Telegram app to play.", false],
    ["Poll: who is for lunch?", true],
  ] as const) {
    const { event_id } = chat.w.hs.arriveAt(
      chat.at + 1,
      ROOM,
      chat.me,
      text(body)
    );
    // oxlint-disable-next-line no-await-in-loop -- they share one homeserver.
    const { edit } = await changing(chat, event_id);
    assert.equal(edit === "sent", plain, body);
  }
});

test("what a bridge marks as no text is not edited", async () => {
  const chat = await chatOn("signal");
  for (const mark of [
    "org.matrix.msc3381.poll.start",
    "fi.mau.telegram.dice",
    "fi.mau.telegram.contact",
    "fi.mau.whatsapp.invite",
  ]) {
    const { event_id } = chat.w.hs.arriveAt(chat.at + 1, ROOM, chat.me, {
      ...text("Lunch?"),
      [mark]: {},
    });
    // oxlint-disable-next-line no-await-in-loop -- they share one homeserver.
    const { edit, removal } = await changing(chat, event_id);
    assert.match(edit, /only plain text is edited here/u);
    assert.equal(removal, "sent");
  }
});

test("a message older than the network allows is neither edited nor deleted, and its limit is said", async () => {
  const chat = await chatOn("whatsapp", Date.now() - 3 * 86_400_000);
  chat.w.hs.features(ROOM, {
    delete: 2,
    delete_max_age: 172_800,
    edit: 2,
    edit_max_age: 900,
  });
  const { edit, removal } = await changing(chat, chat.message);
  assert.match(
    edit,
    /an edit only within 15 minutes, and the message is older/u
  );
  assert.match(removal, /only within 2 days, and the message is older/u);
});

test("a message is edited as often as the network allows, and no more", async () => {
  const chat = await chatOn("whatsapp");
  chat.w.hs.features(ROOM, { delete: 2, edit: 2, edit_max_count: 2 });
  const edit = async () =>
    await chat.w.run(
      call(c.edit, { ...chat.target, message: chat.message, text: "new" })
    );
  const first = await edit();
  const second = await edit();
  const third = await edit();
  assert.deepEqual(
    [first, second, third].map(({ _tag }) => _tag),
    ["Success", "Success", "Failure"]
  );
  assert.match(JSON.stringify(third), /edited 2 times, and this one was/u);
});

test("on Signal a part of a message sent with files is left as it is, since all of it would go", async () => {
  const chat = await chatOn("signal");
  const { at, me, message, w } = chat;
  const file = w.hs.arriveAt(at, ROOM, me, photo);
  w.hs.arriveAt(at, ROOM, me, photo);
  const ofText = await changing(chat, message);
  assert.match(ofText.edit, /one message with 2 more here.*changes them/u);
  assert.match(ofText.removal, /one message with 2 more here.*deletes them/u);
  const ofFile = await changing(chat, file.event_id);
  assert.match(ofFile.removal, /one message with 2 more here/u);
});

test("what is no part of it does not hold a message back", async () => {
  const chat = await chatOn("signal");
  const { at, me, message, w } = chat;
  // Somebody else's of that moment, the account's own of another, an edit and a reaction of its own.
  w.hs.arriveAt(at, ROOM, ALICE, text("hi"));
  w.hs.arriveAt(at + 1, ROOM, me, photo);
  w.hs.arriveAt(at, ROOM, me, {
    ...text("* hello you"),
    "m.new_content": text("hello you"),
    "m.relates_to": { event_id: message, rel_type: "m.replace" },
  });
  w.hs.arriveAt(
    at,
    ROOM,
    me,
    {
      "m.relates_to": {
        event_id: message,
        key: "👍",
        rel_type: "m.annotation",
      },
    },
    "m.reaction"
  );
  assert.deepEqual(await changing(chat, message), {
    edit: "sent",
    removal: "sent",
  });
});

test("WhatsApp's messages of one moment are messages of their own", async () => {
  const chat = await chatOn("whatsapp");
  chat.w.hs.arriveAt(chat.at, ROOM, chat.me, photo);
  assert.deepEqual(await changing(chat, chat.message), {
    edit: "sent",
    removal: "sent",
  });
});
