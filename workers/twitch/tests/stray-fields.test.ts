// What a write takes, and nothing else: a field it does not know is refused by its name, so that no call
// does less than its caller thinks. No engine and no Twitch.
import assert from "node:assert/strict";

import { droppedByWrites } from "person-approval/testing";
import { test } from "vitest";

import * as contracts from "../src/contracts.ts";

test("a write refuses a field it does not take, and says which", () => {
  assert.deepEqual(
    droppedByWrites({
      calls: {
        "twitch::account-settings::change": {
          setting: "display_name",
        },
        "twitch::bits::buy": {
          bits: 1,
        },
        "twitch::bits::cheer": {
          bits: 1,
          channel_id: "12",
          channel_login: "ada",
        },
        "twitch::blocks::set": {
          blocked: true,
          user_id: "12",
        },
        "twitch::categories::follow": {
          category_id: "12",
          following: true,
        },
        "twitch::channel-points::redeem": {
          channel_id: "12",
          channel_login: "ada",
          cost: 1,
          reward_id: "x1",
        },
        "twitch::channel::update": {},
        "twitch::charity::donate": {
          amount: "5",
          channel_id: "77",
          channel_login: "ada",
          currency: "USD",
        },
        "twitch::chat-color::set": {
          color: "#aabbcc",
        },
        "twitch::chat::send": {
          channel_id: "12",
          channel_login: "ada",
          message: "Hello",
        },
        "twitch::clips::create": {
          channel_id: "12",
          channel_login: "ada",
        },
        "twitch::drops::claim": {
          drop_id: "x1",
        },
        "twitch::extensions::use": {
          channel_id: "12",
          channel_login: "ada",
          extension_id: "x1",
        },
        "twitch::follows::set": {
          channel_id: "12",
          channel_login: "ada",
          following: true,
        },
        "twitch::moderation::act": {
          action: "timeout",
          channel_id: "12",
          channel_login: "ada",
          user_id: "12",
          user_login: "bo",
        },
        "twitch::notifications::set": {
          channel_id: "12",
          notify: true,
        },
        "twitch::on-account-removed": {},
        "twitch::polls::vote": {
          channel_id: "12",
          channel_login: "ada",
          choice_id: "x1",
          poll_id: "x1",
        },
        "twitch::predictions::predict": {
          channel_id: "12",
          channel_login: "ada",
          outcome_id: "x1",
          points: 1,
          prediction_id: "x1",
        },
        "twitch::prime-loot::claim": {
          offer_id: "x1",
        },
        "twitch::profile::set": {
          description: "Hello",
        },
        "twitch::reports::send": {
          about: "user",
          reason: "Spam",
          user_id: "12",
          user_login: "bo",
        },
        "twitch::subscriptions::buy": {
          channel_id: "12",
          channel_login: "ada",
          tier: "1000",
        },
        "twitch::subscriptions::prime": {
          channel_id: "12",
          channel_login: "ada",
        },
        "twitch::turbo::buy": {},
        "twitch::watching::list-items::add": {
          item_id: "e1",
          list: "x1",
        },
        "twitch::watching::list-items::remove": {
          item_id: "e1",
          list: "x1",
        },
        "twitch::watching::progress::set": {
          item_id: "e1",
          position_seconds: 0,
        },
        "twitch::watching::watched::set": {
          item_id: "e1",
          watched: true,
        },
        "twitch::whispers::send": {
          message: "Hello",
          to_user_id: "12",
          to_user_login: "bo",
        },
      },
      exported: Object.values(contracts),
      takesMore: {
        "twitch::on-account-removed":
          "The engine puts fields of its own into what it hands an observer.",
        "twitch::watching::list-items::add":
          "The contract of watching, which every service it reads from serves.",
        "twitch::watching::list-items::remove":
          "The contract of watching, which every service it reads from serves.",
        "twitch::watching::progress::set":
          "The contract of watching, which every service it reads from serves.",
        "twitch::watching::watched::set":
          "The contract of watching, which every service it reads from serves.",
      },
    }),
    []
  );
});
