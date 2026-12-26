// What a write takes, and nothing else: a field it does not know is refused by its name, so that no call
// does less than its caller thinks. No engine.
import assert from "node:assert/strict";

import { droppedByWrites } from "person-approval/testing";
import { test } from "vitest";

import * as contracts from "../src/contracts.ts";

const SHARED =
  "Its contract is watching's, which every worker behind it shares.";

test("every write refuses a field it does not take, by its name", () => {
  assert.deepEqual(
    droppedByWrites({
      calls: {
        "patreon::blocks::create": { user_id: "u1" },
        "patreon::blocks::delete": { user_id: "u1" },
        "patreon::chats::send": { body: "Hello", chat_id: "c1" },
        "patreon::comments::create": { body: "Hello", post_id: "p1" },
        "patreon::comments::delete": { comment_id: "m1" },
        "patreon::comments::update": { body: "Hello", comment_id: "m1" },
        "patreon::gifts::create": {
          campaign_id: "c1",
          months: 1,
          tier_id: "t1",
        },
        "patreon::likes::set": { liked: true, post_id: "p1" },
        "patreon::memberships::create": { campaign_id: "c1" },
        "patreon::memberships::delete": { campaign_id: "c1" },
        "patreon::memberships::update": { campaign_id: "c1" },
        "patreon::messages::send": { body: "Hello", campaign_id: "c1" },
        "patreon::notification-settings::update": { topic: "new_posts" },
        "patreon::on-account-removed": {},
        "patreon::payment-methods::update": { payment_method_id: "m1" },
        "patreon::payments::create": { campaign_id: "c1" },
        "patreon::purchases::create": { campaign_id: "c1", product_id: "p1" },
        "patreon::watching::list-items::add": { item_id: "i1", list: "l1" },
        "patreon::watching::list-items::remove": { item_id: "i1", list: "l1" },
        "patreon::watching::progress::set": {
          item_id: "i1",
          position_seconds: 0,
        },
        "patreon::watching::watched::set": { item_id: "i1", watched: true },
      },
      exported: Object.values(contracts),
      takesMore: {
        "patreon::on-account-removed":
          "The engine adds its own fields to what an observer gets.",
        "patreon::watching::list-items::add": SHARED,
        "patreon::watching::list-items::remove": SHARED,
        "patreon::watching::progress::set": SHARED,
        "patreon::watching::watched::set": SHARED,
      },
    }),
    []
  );
});
