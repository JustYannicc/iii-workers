// The backend as the hub calls it, against a stand-in homeserver and bridge: accounts are the
// bridge's logins, chats its portal rooms, messages their events, and each write the Matrix event
// the bridge passes on. Every function refuses any caller but the hub, before reaching anything.
import assert from "node:assert/strict";

import type { Effect } from "effect";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import * as c from "../src/contracts.ts";
import { attachmentId } from "../src/history-map.ts";
import { LOGIN, PHONE } from "./bridge.ts";
import {
  ALICE,
  GROUP,
  MANAGEMENT,
  OWN_GHOST,
  ROOM,
  SERVER,
  USER,
} from "./homeserver.ts";
import { world } from "./world.ts";
import type { World } from "./world.ts";

const ACCOUNT = `whatsapp:${LOGIN}`;

const signedIn = async () => {
  const w = await world();
  w.wa.logins.push({
    id: LOGIN,
    name: PHONE,
    state: { state_event: "CONNECTED" },
  });
  // Signed in through connect: an account here keeps the login.
  await w.keep("personal");
  return w;
};

const ok = async <A, E>(w: World, effect: Effect.Effect<A, E, IIIWorker>) => {
  const result = await w.run(effect);
  assert.ok(result._tag === "Success", `failed: ${JSON.stringify(result)}`);
  return result.success;
};

test("accounts are the bridge's logins, in the model's words", async () => {
  const w = await signedIn();
  w.wa.logins.push({
    id: "41790000008",
    name: "+41 79 000 00 08",
    state: { state_event: "BAD_CREDENTIALS" },
  });
  // Kept under a second name, as two names were kept before one network kept one account.
  await w.keep("old", "41790000008");
  const { accounts } = await ok(w, call(c.accounts, {}));
  assert.deepEqual(
    accounts.map((each) => [each.id, each.network, each.status]),
    [
      [ACCOUNT, "WhatsApp", "connected"],
      ["whatsapp:41790000008", "WhatsApp", "needs_person"],
    ]
  );
});

test("chats are the portal rooms, newest first, the management room left out", async () => {
  const w = await signedIn();
  w.hs.arrive(GROUP, ALICE, { body: "older in the group", msgtype: "m.text" });
  w.hs.arrive(ROOM, ALICE, { body: "a private hello", msgtype: "m.text" });
  w.hs.arrive(MANAGEMENT, USER, { body: "help", msgtype: "m.text" });
  const { chats } = await ok(w, call(c.chats, {}));
  assert.deepEqual(
    chats.map((each) => [
      each.id,
      each.kind,
      each.title,
      each.account,
      each.network,
    ]),
    [
      [ROOM, "direct", "Alice Example", ACCOUNT, "WhatsApp"],
      [GROUP, "group", "Climbing", ACCOUNT, "WhatsApp"],
    ]
  );
  assert.equal(chats[0]?.last_message?.text, "a private hello");
  assert.equal(chats[0]?.unread_count, 1);
  const direct = await ok(w, call(c.chats, { kind: "group" }));
  assert.deepEqual(
    direct.chats.map((each) => each.id),
    [GROUP]
  );
  const archived = await ok(w, call(c.chats, { inbox: "archive" }));
  assert.deepEqual(archived.chats, []);
  const one = await ok(w, call(c.chat, { chat: ROOM }));
  assert.equal(one.chat.title, "Alice Example");
});

test("history: text, a reply, an edit applied, a reaction, a file, a redaction; who sent what", async () => {
  const w = await signedIn();
  const first = w.hs.arrive(ROOM, ALICE, { body: "hello", msgtype: "m.text" });
  w.hs.arrive(ROOM, OWN_GHOST, {
    body: "> <@a> hello\n\nhi back",
    "m.relates_to": { "m.in_reply_to": { event_id: first.event_id } },
    msgtype: "m.text",
  });
  w.hs.arrive(ROOM, ALICE, {
    body: "* hello there",
    "m.new_content": { body: "hello there", msgtype: "m.text" },
    "m.relates_to": { event_id: first.event_id, rel_type: "m.replace" },
    msgtype: "m.text",
  });
  w.hs.arrive(
    ROOM,
    USER,
    {
      "m.relates_to": {
        event_id: first.event_id,
        key: "👍",
        rel_type: "m.annotation",
      },
    },
    "m.reaction"
  );
  const photo = w.hs.arrive(ROOM, ALICE, {
    body: "beach.jpg",
    info: { mimetype: "image/jpeg", size: 3 },
    msgtype: "m.image",
    url: "mxc://chats.example.org/m1",
  });
  const gone = w.hs.arrive(ROOM, ALICE, { body: "oops", msgtype: "m.text" });
  gone.unsigned = { redacted_because: {} };
  gone.content = {};
  const page = await ok(w, call(c.list, { chat: ROOM }));
  const byId = new Map(page.messages.map((each) => [each.id, each]));
  assert.equal(page.messages.length, 4);
  assert.equal(byId.get(first.event_id)?.text, "hello there");
  assert.ok(byId.get(first.event_id)?.edited_at !== undefined);
  assert.deepEqual(byId.get(first.event_id)?.reactions, [
    { person: USER, reaction: "👍" },
  ]);
  assert.equal(byId.get(first.event_id)?.sender.name, "Alice Example");
  assert.equal(byId.get(first.event_id)?.from_me, false);
  const reply = page.messages.find((each) => each.reply_to === first.event_id);
  assert.equal(reply?.text, "hi back");
  assert.equal(reply?.from_me, true);
  assert.deepEqual(byId.get(photo.event_id)?.attachments, [
    {
      file_name: "beach.jpg",
      id: attachmentId(ROOM, photo.event_id),
      kind: "image",
      mime_type: "image/jpeg",
      size_bytes: 3,
    },
  ]);
  assert.equal(byId.get(gone.event_id)?.deleted, true);
  assert.equal(byId.get(gone.event_id)?.text, undefined);
});

test("an attachment's bytes come from the file the message names, through the homeserver's media", async () => {
  const w = await signedIn();
  w.hs.store("m1", Buffer.from("jpg"), "image/jpeg");
  const photo = w.hs.arrive(ROOM, ALICE, {
    body: "beach.jpg",
    info: { mimetype: "image/jpeg" },
    msgtype: "m.image",
    url: "mxc://chats.example.org/m1",
  });
  const got = await ok(
    w,
    call(c.attachment, { attachment: attachmentId(ROOM, photo.event_id) })
  );
  assert.deepEqual(got, {
    attachment: attachmentId(ROOM, photo.event_id),
    base64: Buffer.from("jpg").toString("base64"),
    file_name: "beach.jpg",
    mime_type: "image/jpeg",
    size_bytes: 3,
  });
  const small = await w.run(
    call(c.attachment, {
      attachment: attachmentId(ROOM, photo.event_id),
      most_bytes: 2,
    })
  );
  assert.ok(small._tag === "Failure");
  assert.equal(small.failure._tag, "Refused");
});

test("writes: send, reply, a file, edit, react and unreact, unsend, mark read", async () => {
  const w = await signedIn();
  const first = w.hs.arrive(ROOM, ALICE, { body: "hello", msgtype: "m.text" });
  const sent = await ok(
    w,
    call(c.send, {
      account: `whatsapp:${LOGIN}`,
      chat: ROOM,
      reply_to: first.event_id,
      text: "hi",
    })
  );
  assert.equal(sent.chat, ROOM);
  assert.deepEqual(w.hs.find(sent.message)?.content, {
    body: "hi",
    "m.relates_to": { "m.in_reply_to": { event_id: first.event_id } },
    msgtype: "m.text",
  });
  const file = await ok(
    w,
    call(c.send, {
      account: `whatsapp:${LOGIN}`,
      attachment: {
        base64: Buffer.from("pdf!").toString("base64"),
        file_name: "plan.pdf",
        mime_type: "application/pdf",
      },
      chat: ROOM,
      text: "the plan",
    })
  );
  const fileEvent = w.hs.find(file.message);
  assert.equal(fileEvent?.content.msgtype, "m.file");
  assert.equal(fileEvent?.content.body, "the plan");
  assert.equal(fileEvent?.content.filename, "plan.pdf");
  assert.deepEqual(w.hs.media.get("m1")?.data, Buffer.from("pdf!"));

  await ok(
    w,
    call(c.edit, {
      account: `whatsapp:${LOGIN}`,
      chat: ROOM,
      message: sent.message,
      text: "hi there",
    })
  );
  const edit = w.hs.all().at(-1);
  assert.deepEqual(edit?.content["m.relates_to"], {
    event_id: sent.message,
    rel_type: "m.replace",
  });
  assert.deepEqual(edit?.content["m.new_content"], {
    body: "hi there",
    msgtype: "m.text",
  });

  await ok(
    w,
    call(c.react, {
      account: `whatsapp:${LOGIN}`,
      chat: ROOM,
      message: first.event_id,
      reaction: "❤️",
    })
  );
  const reaction = w.hs.all().at(-1);
  assert.equal(reaction?.type, "m.reaction");
  await ok(
    w,
    call(c.react, {
      account: `whatsapp:${LOGIN}`,
      chat: ROOM,
      message: first.event_id,
      reaction: "❤️",
      remove: true,
    })
  );
  assert.ok(reaction?.unsigned?.redacted_because !== undefined);
  // None is left: saying it was done would hide one the person set in the network's own app.
  const none = await w.run(
    call(c.react, {
      account: `whatsapp:${LOGIN}`,
      chat: ROOM,
      message: first.event_id,
      reaction: "❤️",
      remove: true,
    })
  );
  assert.ok(
    none._tag === "Failure" && none.failure._tag === "Refused",
    JSON.stringify(none)
  );
  assert.match(
    none.failure.reason,
    /no such reaction of this account's was found/u
  );

  await ok(
    w,
    call(c.remove, {
      account: `whatsapp:${LOGIN}`,
      chat: ROOM,
      message: sent.message,
    })
  );
  assert.ok(w.hs.find(sent.message)?.unsigned?.redacted_because !== undefined);
  const onlyMine = await w.run(
    call(c.remove, {
      account: `whatsapp:${LOGIN}`,
      chat: ROOM,
      for_everyone: false,
      message: first.event_id,
    })
  );
  assert.ok(
    onlyMine._tag === "Failure" && onlyMine.failure._tag === "NotSupported"
  );
  assert.equal(onlyMine.failure.route, "another_route");

  await ok(w, call(c.markRead, { account: `whatsapp:${LOGIN}`, chat: ROOM }));
  const marked = w.hs.recorded.filter((each) =>
    each.path.endsWith("/read_markers")
  );
  assert.equal(marked.length, 1);
  // Read up to the newest event of the chat's history.
  assert.deepEqual(marked[0]?.body, {
    "m.fully_read": w.hs.all().at(-1)?.event_id,
    "m.read": w.hs.all().at(-1)?.event_id,
  });
});

test("an edit keeps plain text's kind, and leaves anything it would not change on the network as it is", async () => {
  const w = await signedIn();
  const account = `whatsapp:${LOGIN}`;
  const emote = w.hs.arrive(ROOM, OWN_GHOST, {
    body: "waves",
    msgtype: "m.emote",
  });
  await ok(
    w,
    call(c.edit, { account, chat: ROOM, message: emote.event_id, text: "bows" })
  );
  const edited = w.hs.all().at(-1);
  assert.deepEqual(edited?.content["m.new_content"], {
    body: "bows",
    msgtype: "m.emote",
  });
  assert.equal(edited?.content.msgtype, "m.emote");

  /** An edit of `message` answers NotSupported on `route` for WhatsApp and sends nothing. */
  const leftAsItIs = async (
    message: string,
    route: "another_route" | "not_possible"
  ) => {
    const before = w.hs.all().length;
    const refused = await w.run(
      call(c.edit, { account, chat: ROOM, message, text: "a new text" })
    );
    assert.ok(
      refused._tag === "Failure" && refused.failure._tag === "NotSupported"
    );
    assert.equal(refused.failure.route, route);
    assert.equal(refused.failure.network, "whatsapp");
    assert.equal(w.hs.all().length, before);
  };

  // What the replacement's text alone would lose, and a notice, whose edit the bridge drops.
  const picture = w.hs.arrive(ROOM, OWN_GHOST, {
    body: "the view",
    filename: "view.jpg",
    info: { mimetype: "image/jpeg", size: 4 },
    msgtype: "m.image",
    url: "mxc://example.org/m9",
  });
  await leftAsItIs(picture.event_id, "another_route");
  const notice = w.hs.arrive(ROOM, OWN_GHOST, {
    body: "Unknown message type",
    msgtype: "m.notice",
  });
  await leftAsItIs(notice.event_id, "another_route");
  // Not a message, though it says text: the event's own type decides.
  const sticker = w.hs.arrive(
    ROOM,
    OWN_GHOST,
    { body: "a sticker", msgtype: "m.text", url: "mxc://example.org/m10" },
    "m.sticker"
  );
  await leftAsItIs(sticker.event_id, "another_route");

  // An edit is not a message of its own: it names the one it changed.
  const original = w.hs.arrive(ROOM, OWN_GHOST, {
    body: "hi",
    msgtype: "m.text",
  });
  const anEdit = w.hs.arrive(ROOM, OWN_GHOST, {
    body: "* hi there",
    "m.new_content": { body: "hi there", msgtype: "m.text" },
    "m.relates_to": { event_id: original.event_id, rel_type: "m.replace" },
    msgtype: "m.text",
  });
  await leftAsItIs(anEdit.event_id, "not_possible");

  const gone = w.hs.arrive(ROOM, OWN_GHOST, {
    body: "oops",
    msgtype: "m.text",
  });
  await ok(w, call(c.remove, { account, chat: ROOM, message: gone.event_id }));
  await leftAsItIs(gone.event_id, "not_possible");
});

test("a message somebody else sent, a deleted one and an edit are neither edited nor deleted", async () => {
  const w = await signedIn();
  const account = `whatsapp:${LOGIN}`;
  const text = { body: "hi", msgtype: "m.text" };
  const theirs = w.hs.arrive(ROOM, ALICE, text);
  const own = w.hs.arrive(ROOM, OWN_GHOST, text);
  const anEdit = w.hs.arrive(ROOM, OWN_GHOST, {
    body: "* ho",
    "m.new_content": { body: "ho", msgtype: "m.text" },
    "m.relates_to": { event_id: own.event_id, rel_type: "m.replace" },
    msgtype: "m.text",
  });
  const gone = w.hs.arrive(ROOM, OWN_GHOST, text);
  await ok(w, call(c.remove, { account, chat: ROOM, message: gone.event_id }));
  const before = w.hs.recorded.filter((each) => each.method !== "GET").length;
  for (const [event, why] of [
    [theirs, /"_tag":"Refused".*did not send that message/u],
    [anEdit, /"_tag":"NotSupported".*an edit of another message/u],
    [gone, /"_tag":"NotSupported".*was deleted/u],
  ] as const) {
    const target = { account, chat: ROOM, message: event.event_id };
    for (const asked of [
      call(c.remove, target),
      call(c.edit, { ...target, text: "new" }),
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- they share one homeserver.
      const refused = await w.run<unknown, unknown>(asked);
      assert.ok(refused._tag === "Failure", JSON.stringify(refused));
      assert.match(JSON.stringify(refused.failure), why);
    }
  }
  const after = w.hs.recorded.filter((each) => each.method !== "GET").length;
  assert.equal(after, before);
});

test("a message asked for alone is as a list gives it: as it reads now, with its reactions", async () => {
  const w = await signedIn();
  const own = w.hs.arrive(ROOM, OWN_GHOST, { body: "hi", msgtype: "m.text" });
  for (const [sender, body] of [
    [OWN_GHOST, "hi there"],
    // Nobody else's edit changes it.
    [ALICE, "not mine"],
  ] as const) {
    w.hs.arrive(ROOM, sender, {
      body: `* ${body}`,
      "m.new_content": { body, msgtype: "m.text" },
      "m.relates_to": { event_id: own.event_id, rel_type: "m.replace" },
      msgtype: "m.text",
    });
  }
  w.hs.arrive(
    ROOM,
    ALICE,
    {
      "m.relates_to": {
        event_id: own.event_id,
        key: "👍",
        rel_type: "m.annotation",
      },
    },
    "m.reaction"
  );
  const { message } = await ok(
    w,
    call(c.get, { chat: ROOM, message: own.event_id })
  );
  assert.equal(message.text, "hi there");
  assert.equal(message.from_me, true);
  assert.deepEqual(message.reactions, [{ person: ALICE, reaction: "👍" }]);
  const { messages } = await ok(w, call(c.list, { chat: ROOM }));
  assert.deepEqual(
    messages.find(({ id }) => id === own.event_id),
    message
  );
});

test("what this backend does not carry answers NotSupported for the chat's network", async () => {
  const w = await signedIn();
  const typing = await w.run(
    call(c.typing, { account: `whatsapp:${LOGIN}`, chat: ROOM, typing: true })
  );
  assert.ok(
    typing._tag === "Failure" && typing.failure._tag === "NotSupported"
  );
  assert.equal(typing.failure.network, "WhatsApp");
  assert.match(typing.failure.reason, /^needs another route: /u);
  const story = await w.run(
    call(c.story, {
      account: ACCOUNT,
      attachment: { base64: "", file_name: "a", mime_type: "image/png" },
    })
  );
  assert.ok(story._tag === "Failure" && story.failure._tag === "NotSupported");
  assert.equal(story.failure.route, "not_possible");
});

test("people come from the bridge's search", async () => {
  const w = await signedIn();
  const { people } = await ok(
    w,
    call(c.people, { account: ACCOUNT, query: "Alice" })
  );
  assert.deepEqual(people, [
    { id: ALICE, name: "Alice Example", phone: "+41790000001" },
  ]);
  assert.deepEqual(w.wa.recorded.at(-1)?.query, {
    login_id: LOGIN,
    user_id: USER,
  });
});

test("search asks the homeserver for words, and says where to go without them", async () => {
  const w = await signedIn();
  w.hs.arrive(ROOM, ALICE, { body: "the climbing plan", msgtype: "m.text" });
  w.hs.arrive(ROOM, ALICE, { body: "something else", msgtype: "m.text" });
  const found = await ok(w, call(c.search, { query: "climbing" }));
  assert.deepEqual(
    found.messages.map((each) => each.text),
    ["the climbing plan"]
  );
  const none = await w.run(call(c.search, {}));
  assert.ok(none._tag === "Failure" && none.failure._tag === "NotSupported");
});

test("search keeps only messages with the media asked for", async () => {
  const w = await signedIn();
  const said = {
    file: { body: "trip.pdf", msgtype: "m.file", url: "mxc://stand.in/pdf" },
    image: { body: "trip.jpg", msgtype: "m.image", url: "mxc://stand.in/jpg" },
    link: { body: "trip https://example.com/plan", msgtype: "m.text" },
    text: { body: "the trip plan", msgtype: "m.text" },
    video: { body: "trip.mp4", msgtype: "m.video", url: "mxc://stand.in/mp4" },
  };
  const ids = new Map(
    Object.entries(said).map(([kind, content]) => [
      w.hs.arrive(ROOM, ALICE, content).event_id,
      kind,
    ])
  );
  const find = async (input: typeof c.search.input.Type) => {
    const { messages } = await ok(w, call(c.search, input));
    return new Set(messages.map(({ id }) => ids.get(id)));
  };
  const query = "trip";
  assert.deepEqual(await find({ media: "image", query }), new Set(["image"]));
  assert.deepEqual(await find({ media: "video", query }), new Set(["video"]));
  assert.deepEqual(await find({ media: "file", query }), new Set(["file"]));
  assert.deepEqual(await find({ media: "link", query }), new Set(["link"]));
  assert.deepEqual(
    await find({ media: "any", query }),
    new Set(["file", "image", "link", "video"])
  );
  assert.deepEqual(await find({ query }), new Set(Object.keys(said)));
});

const textOf = (body: string) => ({ body, msgtype: "m.text" });

/** A world with a chat, and an edit of one of its messages by `sender`. */
const edits = async () => {
  const w = await signedIn();
  const edit = (of: string, body: string, sender = ALICE) =>
    w.hs.arrive(ROOM, sender, {
      ...textOf(`* ${body}`),
      "m.new_content": textOf(body),
      "m.relates_to": { event_id: of, rel_type: "m.replace" },
    });
  const say = (body: string) => w.hs.arrive(ROOM, ALICE, textOf(body));
  const find = async (query: string) => {
    const { messages } = await ok(w, call(c.search, { query }));
    return messages.map(({ id, text }) => [id, text]);
  };
  return { edit, find, say, w };
};

test("search finds a message by the words of its edit, and shows it once, as it reads now", async () => {
  const { edit, find, say } = await edits();
  const meet = say("see you at five").event_id;
  edit(meet, "see you at the station");
  const train = say("the station is loud").event_id;
  edit(train, "the station is quiet");
  edit("$gone", "a station nobody has");
  assert.deepEqual(await find("station"), [
    [train, "the station is quiet"],
    [meet, "see you at the station"],
  ]);
  edit(meet, "see you at the airport");
  assert.deepEqual(await find("at the station"), [
    [meet, "see you at the airport"],
  ]);
});

test("a deleted message gets no words back from its edit, in a search or in the chat", async () => {
  const { edit, find, say, w } = await edits();
  const unsent = say("a secret");
  edit(unsent.event_id, "a bigger secret");
  unsent.unsigned = { redacted_because: {} };
  unsent.content = {};
  assert.deepEqual(await find("secret"), []);
  const { messages } = await ok(w, call(c.list, { chat: ROOM }));
  assert.deepEqual(
    messages.map(({ deleted, id, text }) => [id, deleted, text]),
    [[unsent.event_id, true, undefined]]
  );
});

test("another person's edit changes nothing; the person's own does, whichever ghost their phone wrote as", async () => {
  const { edit, say, w } = await edits();
  const hers = say("I pay").event_id;
  edit(hers, "you pay", `@whatsapp_41790000002:${SERVER}`);
  const ghosts = [OWN_GHOST, `@whatsapp_lid-100200300:${SERVER}`];
  const mine = ghosts.map(
    (ghost) => w.hs.arrive(ROOM, ghost, textOf("on my way")).event_id
  );
  for (const id of mine) {
    edit(id, "nearly there", USER);
  }
  const { messages } = await ok(w, call(c.list, { chat: ROOM }));
  assert.deepEqual(
    new Map(messages.map(({ id, text }) => [id, text])),
    new Map([
      ...mine.map((id) => [id, "nearly there"] as const),
      [hers, "I pay"],
    ])
  );
});

test("every function refuses a caller that is not the hub, before reaching the homeserver", async () => {
  const w = await signedIn();
  const calls: readonly Effect.Effect<
    unknown,
    { readonly _tag: string },
    IIIWorker
  >[] = [
    call(c.send, { account: `whatsapp:${LOGIN}`, chat: ROOM, text: "hi" }),
    call(c.list, { chat: ROOM }),
    call(c.accounts, {}),
    call(c.typing, { account: `whatsapp:${LOGIN}`, chat: ROOM, typing: true }),
  ];
  const results = await Promise.all(
    ["harness", "connect"].flatMap((caller) =>
      calls.map(async (effect) => await w.run(effect, caller))
    )
  );
  for (const result of results) {
    assert.ok(result._tag === "Failure");
    assert.equal(result.failure._tag, "Refused");
  }
  assert.deepEqual(w.hs.recorded, []);
  assert.deepEqual(w.wa.recorded, []);
});

test("a refusal says the status and the errcode, never the server's own words", async () => {
  const w = await signedIn();
  // The server's text names a contact and a login: none of it may reach the failure.
  w.hs.refusing.with = {
    errcode: "M_FORBIDDEN",
    error: `@whatsapp_${LOGIN}:chats.example.org is not in ${ALICE} with ${PHONE}`,
    status: 403,
  };
  const result = await w.run(call(c.chat, { chat: ROOM }));
  assert.ok(
    result._tag === "Failure" && result.failure._tag === "Refused",
    JSON.stringify(result)
  );
  assert.match(result.failure.reason, /it answered 403 \(M_FORBIDDEN\)$/u);
  const said = JSON.stringify(result.failure);
  for (const word of [LOGIN, PHONE, ALICE, "is not in"]) {
    assert.ok(!said.includes(word), `the failure holds ${word}: ${said}`);
  }
  // An errcode not of the right form is left out too.
  w.hs.refusing.with = {
    errcode: "M_FORBIDDEN because +41",
    error: "x",
    status: 500,
  };
  const odd = await w.run(call(c.chat, { chat: ROOM }));
  assert.ok(
    odd._tag === "Failure" && odd.failure._tag === "BackendUnavailable",
    JSON.stringify(odd)
  );
  assert.match(odd.failure.reason, /it answered 500$/u);
});

test("a room is direct only when the bridge says so: a channel, a status and a group without a name are groups", async () => {
  const w = await signedIn();
  const info = w.hs.stateOf(ROOM).find((each) => each.type === "m.bridge");
  assert.ok(info !== undefined);
  const kindOf = async () => {
    const { chat } = await ok(w, call(c.chat, { chat: ROOM }));
    return chat.kind;
  };
  assert.equal(await kindOf(), "direct");
  // Three members, the bot among them, whatever the room is.
  info.content["com.beeper.room_type.v2"] = "group_dm";
  assert.equal(await kindOf(), "group");
  delete info.content["com.beeper.room_type"];
  delete info.content["com.beeper.room_type.v2"];
  assert.equal(await kindOf(), "group");
});
