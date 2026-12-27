// Who is in a chat, as each network's bridge fills its rooms: the person under one id or two, the
// other one there or left out, a channel or a status whose followers no bridge names. The hub says
// from this whom a message reaches, so somebody who sees a chat is never missing.
import assert from "node:assert/strict";

import { test } from "vitest";

import type { RoomEvent } from "../src/matrix.ts";
import { botOf, chatOf, portalInfo, selfOf } from "../src/portals.ts";

const SERVER = "chats.example.org";
const ME = `@iii:${SERVER}`;
const LOGIN = {
  signal: "aaaaaaaa-0000-4000-8000-111111111111",
  telegram: "4177",
  twitter: "1001",
  whatsapp: "41790000009",
};
const ADA = "bbbbbbbb-0000-4000-8000-222222222222";

/** WhatsApp's id for a chat: who or what it is, and on which of its servers. */
const chatId = (user: string, server = "s.whatsapp.net") => `${user}@${server}`;

const event = (
  type: string,
  state_key: string,
  content: RoomEvent["content"]
) => ({
  content: { ...content },
  event_id: `$${type}${state_key}`,
  origin_server_ts: 0,
  sender: ME,
  state_key,
  type,
});

interface Case {
  readonly what: string;
  readonly network: keyof typeof LOGIN;
  /** The id the bridge gives the chat. */
  readonly channel: string;
  readonly direct: boolean;
  /** Who is in the room besides the account and the bot, by the user id of their ghosts or whole. */
  readonly ghosts: readonly string[];
  /** The others it names, by the same ids, and how many it says are in it, the person counted once. */
  readonly others: readonly string[];
  readonly count: number;
}

const GUEST = `@guest:${SERVER}`;

const CASES: readonly Case[] = [
  {
    channel: chatId("777", "lid"),
    count: 3,
    direct: true,
    ghosts: ["lid-999", "lid-777", GUEST],
    network: "whatsapp",
    others: ["lid-777", GUEST],
    what: "a WhatsApp chat that somebody of the homeserver was added to",
  },
  {
    channel: chatId("4178"),
    count: 3,
    direct: true,
    ghosts: ["4178", "bot-55"],
    network: "whatsapp",
    others: ["4178", "bot-55"],
    what: "a WhatsApp chat with a bot in it",
  },
  {
    channel: chatId("777", "lid"),
    count: 3,
    direct: true,
    ghosts: ["4178", "lid-999", "lid-777"],
    network: "whatsapp",
    others: ["4178", "lid-777"],
    what: "a WhatsApp chat that still holds the other person's old number",
  },
  {
    channel: chatId("777", "lid"),
    count: 3,
    direct: true,
    ghosts: ["lid-999"],
    network: "whatsapp",
    others: ["lid-999"],
    what: "a WhatsApp chat with one hidden number that is not the other person's",
  },
  {
    channel: ADA,
    count: 3,
    direct: true,
    ghosts: [LOGIN.signal, ADA, GUEST],
    network: "signal",
    others: [ADA, GUEST],
    what: "a Signal chat that somebody of the homeserver was added to",
  },
  {
    channel: chatId("4178"),
    count: 2,
    direct: true,
    ghosts: ["4178"],
    network: "whatsapp",
    others: ["4178"],
    what: "a WhatsApp chat by number",
  },
  {
    channel: chatId("777", "lid"),
    count: 2,
    direct: true,
    ghosts: ["lid-999", "lid-777"],
    network: "whatsapp",
    others: ["lid-777"],
    what: "a WhatsApp chat by hidden number, the person in it under theirs too",
  },
  {
    channel: chatId("4178"),
    count: 2,
    direct: true,
    ghosts: [LOGIN.whatsapp],
    network: "whatsapp",
    others: [],
    what: "a WhatsApp chat whose other person is not in the room",
  },
  {
    channel: chatId(LOGIN.whatsapp),
    count: 1,
    direct: true,
    ghosts: [LOGIN.whatsapp],
    network: "whatsapp",
    others: [],
    what: "the person's own WhatsApp chat",
  },
  {
    channel: chatId("status", "broadcast"),
    count: 1,
    direct: false,
    ghosts: ["lid-999", "4178"],
    network: "whatsapp",
    others: [],
    what: "a WhatsApp status",
  },
  {
    channel: chatId("120363", "newsletter"),
    count: 1,
    direct: false,
    ghosts: ["lid-999"],
    network: "whatsapp",
    others: [],
    what: "a WhatsApp channel",
  },
  {
    channel: chatId("120363", "g.us"),
    count: 2,
    direct: false,
    ghosts: [LOGIN.whatsapp, "4178"],
    network: "whatsapp",
    others: ["4178"],
    what: "a small WhatsApp group",
  },
  {
    channel: `PNI:${ADA}`,
    count: 2,
    direct: true,
    ghosts: [LOGIN.signal],
    network: "signal",
    others: [],
    what: "a Signal chat with somebody known by number alone",
  },
  {
    channel: ADA,
    count: 2,
    direct: true,
    ghosts: [LOGIN.signal, ADA],
    network: "signal",
    others: [ADA],
    what: "a Signal chat",
  },
  {
    channel: LOGIN.signal,
    count: 1,
    direct: true,
    ghosts: [LOGIN.signal],
    network: "signal",
    others: [],
    what: "Signal's Note to Self",
  },
  {
    channel: `${LOGIN.twitter}-2002`,
    count: 2,
    direct: true,
    ghosts: [LOGIN.twitter],
    network: "twitter",
    others: [],
    what: "an X chat whose other person is not in the room",
  },
  {
    channel: `2002-${LOGIN.twitter}`,
    count: 2,
    direct: true,
    ghosts: [LOGIN.twitter, "2002"],
    network: "twitter",
    others: ["2002"],
    what: "an X chat",
  },
  {
    channel: `${LOGIN.twitter}-${LOGIN.twitter}`,
    count: 1,
    direct: true,
    ghosts: [LOGIN.twitter],
    network: "twitter",
    others: [],
    what: "the person's own X chat",
  },
  {
    channel: "2002-3003",
    count: 2,
    direct: true,
    ghosts: [LOGIN.twitter],
    network: "twitter",
    others: [],
    what: "an X chat whose id names two others",
  },
  {
    channel: chatId(LOGIN.whatsapp, "elsewhere.net"),
    count: 2,
    direct: true,
    ghosts: [LOGIN.whatsapp],
    network: "whatsapp",
    others: [],
    what: "a WhatsApp chat on a server this worker does not know",
  },
  {
    channel: `user:${LOGIN.telegram}`,
    count: 1,
    direct: true,
    ghosts: [LOGIN.telegram],
    network: "telegram",
    others: [],
    what: "Telegram's Saved Messages",
  },
  {
    channel: "channel:99",
    count: 1,
    direct: false,
    ghosts: [LOGIN.telegram, "channel-99"],
    network: "telegram",
    others: [],
    what: "a Telegram channel, which has a ghost of its own",
  },
];

for (const each of CASES) {
  const { channel, count, direct, ghosts, network, others, what } = each;
  test(`${what} says who sees it, and holds the person once`, () => {
    const account = `${network}:${LOGIN[network]}`;
    const ghostOf = (user: string) =>
      user.startsWith("@") ? user : `@${network}_${user}:${SERVER}`;
    const users = [`@${network}bot:${SERVER}`, ME, ...ghosts.map(ghostOf)];
    const state = [
      event("m.bridge", "x", {
        channel: { id: channel },
        protocol: { id: network },
        ...(direct && {
          "com.beeper.room_type": "dm",
          "com.beeper.room_type.v2": "dm",
        }),
      }),
      ...users.map((user) =>
        event("m.room.member", user, { membership: "join" })
      ),
    ];
    const info = portalInfo(state);
    assert.ok(info !== undefined);
    const chat = chatOf({
      account,
      bot: botOf(network),
      id: "!room",
      info,
      joined: {
        state: { events: state },
        summary: { "m.joined_member_count": users.length },
      },
      last: undefined,
      self: selfOf(ME, account),
    });
    assert.equal(chat.kind, direct ? "direct" : "group");
    assert.deepEqual(
      chat.participants.map((person) => [person.id, person.is_self === true]),
      [[ME, true], ...others.map((user) => [ghostOf(user), false])]
    );
    assert.equal(chat.participant_count, count);
  });
}
