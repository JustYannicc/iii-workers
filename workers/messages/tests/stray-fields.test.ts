// What a write takes, and nothing else: a field it does not know is refused by its name, so that no call
// does less than its caller thinks. No engine and no network.
import assert from "node:assert/strict";

import { droppedByWrites } from "person-approval/testing";
import { test } from "vitest";

import * as contracts from "../src/contracts.ts";

const sender = { from: "+15550100", network: "Signal" };
const inChat = { ...sender, chat: "bridges:c1", to: "Ada" };
const account = "bridges:a1";
const message = "m1";
const sent_at = "2026-12-24T09:00:00Z";
const ada = { id: "bridges:p1", name: "Ada" };

test("a write refuses a field it does not take, and says which", () => {
  assert.deepEqual(
    droppedByWrites({
      calls: {
        "messages::attachments::get": { attachment: "bridges:f1" },
        "messages::backends::deliver": {
          event: {
            account: "a1",
            chat: "c1",
            event_id: "e1",
            kind: "new",
            message_id: "m1",
            sent_at: "2026-12-24T09:00:00Z",
          },
        },
        "messages::calls::start": inChat,
        "messages::chats::admins": { ...inChat, add: [ada] },
        "messages::chats::arrange": { ...inChat, archived: true },
        "messages::chats::create": {
          ...sender,
          account,
          people: [ada],
          title: "Trip",
        },
        "messages::chats::leave": inChat,
        "messages::chats::mark-read": inChat,
        "messages::chats::mark-unread": inChat,
        "messages::chats::members": { ...inChat, add: [ada] },
        "messages::chats::start": { ...sender, account, person: ada },
        "messages::chats::update": { ...inChat, title: "Trip" },
        "messages::delete": { ...inChat, message, sent_at },
        "messages::edit": { ...inChat, message, sent_at, text: "Hello" },
        "messages::forward": { ...inChat, from_chat: "bridges:c2", message },
        "messages::locations::share": {
          ...inChat,
          latitude: 47.3,
          longitude: 8.5,
        },
        "messages::notes::send": { text: "Hello" },
        "messages::people::block": {
          ...sender,
          account,
          blocked: true,
          person: ada,
        },
        "messages::pin": { ...inChat, message, pinned: true },
        "messages::polls::create": {
          ...inChat,
          choices: ["Monday", "Friday"],
          question: "When?",
        },
        "messages::profile::update": { ...sender, account, name: "Ada" },
        "messages::react": { ...inChat, message, reaction: "👍" },
        "messages::report": inChat,
        "messages::send": { ...inChat, text: "Hello" },
        "messages::stories::post": {
          ...sender,
          account,
          attachment: {
            file: { bucket: "b", etag: "e", key: "k" },
            file_name: "a.jpg",
            mime_type: "image/jpeg",
            size_bytes: 10,
          },
        },
        "messages::typing": { ...inChat, typing: true },
      },
      exported: Object.values(contracts),
      takesMore: {
        "messages::backends::deliver":
          "A backend is released apart from the hub, and a newer one may say more of a message, which has to arrive all the same.",
        "messages::notes::send":
          "Other workers tell the person something through it and are installed apart from the hub: a lost note is worse than a lost field.",
      },
    }),
    []
  );
});
