// What a write takes, and nothing else: a field it does not know is refused by its name, so that no call
// does less than the hub was asked for. No engine and no homeserver.
import assert from "node:assert/strict";

import { droppedByWrites } from "person-approval/testing";
import { test } from "vitest";

import * as contracts from "../src/contracts.ts";

const account = "a1";
const inChat = { account, chat: "c1" };
const inMessage = { ...inChat, message: "m1" };
const ada = { id: "p1", name: "Ada" };
const signIn = { account: "work", service: "bridges-signal" };

test("a write refuses a field it does not take, and says which", () => {
  assert.deepEqual(
    droppedByWrites({
      calls: {
        "messages-bridges::calls::start": inChat,
        "messages-bridges::chats::admins": { ...inChat, add: [ada] },
        "messages-bridges::chats::arrange": { ...inChat, archived: true },
        "messages-bridges::chats::create": {
          account,
          people: [ada],
          title: "Trip",
        },
        "messages-bridges::chats::leave": inChat,
        "messages-bridges::chats::mark-read": inChat,
        "messages-bridges::chats::mark-unread": inChat,
        "messages-bridges::chats::members": { ...inChat, add: [ada] },
        "messages-bridges::chats::start": { account, person: ada },
        "messages-bridges::chats::update": { ...inChat, title: "Trip" },
        "messages-bridges::delete": inMessage,
        "messages-bridges::edit": { ...inMessage, text: "Hello" },
        "messages-bridges::events::look": { only: "main" },
        "messages-bridges::forward": { ...inMessage, from_chat: "c2" },
        "messages-bridges::locations::share": {
          ...inChat,
          latitude: 47.3,
          longitude: 8.5,
        },
        "messages-bridges::people::block": {
          account,
          blocked: true,
          person: ada,
        },
        "messages-bridges::pin": { ...inMessage, pinned: true },
        "messages-bridges::polls::create": {
          ...inChat,
          choices: ["Monday", "Friday"],
          question: "When?",
        },
        "messages-bridges::profile::update": { account, name: "Ada" },
        "messages-bridges::react": { ...inMessage, reaction: "👍" },
        "messages-bridges::report": inChat,
        "messages-bridges::send": { ...inChat, text: "Hello" },
        "messages-bridges::sign-in::bring": {
          secret_cookies: [{ name: "ct0", value: "made up" }],
          service: signIn.service,
        },
        "messages-bridges::sign-in::cancel": { ...signIn, sign_in_id: "s1" },
        "messages-bridges::sign-in::confirm": {
          ...signIn,
          sign_in: "b1",
          yes: true,
        },
        "messages-bridges::sign-in::drop-brought": {
          mark: "m1",
          service: signIn.service,
        },
        "messages-bridges::sign-in::forget": signIn,
        "messages-bridges::sign-in::step": signIn,
        "messages-bridges::stories::post": {
          account,
          attachment: {
            base64: "aGk=",
            file_name: "a.jpg",
            mime_type: "image/jpeg",
          },
        },
        "messages-bridges::typing": { ...inChat, typing: true },
      },
      exported: Object.values(contracts),
      takesMore: {
        "messages-bridges::events::look":
          "Only this worker calls it, by its contract.",
        "messages-bridges::sign-in::bring":
          "Connect's own contract, which every worker with sign-in steps serves.",
        "messages-bridges::sign-in::cancel":
          "Connect's own contract, which every worker with sign-in steps serves.",
        "messages-bridges::sign-in::confirm":
          "Connect's own contract, which every worker with sign-in steps serves.",
        "messages-bridges::sign-in::drop-brought":
          "Connect's own contract, which every worker with sign-in steps serves.",
        "messages-bridges::sign-in::forget":
          "Connect's own contract, which every worker with sign-in steps serves.",
        "messages-bridges::sign-in::step":
          "Connect's own contract, which every worker with sign-in steps serves.",
      },
    }),
    []
  );
});
