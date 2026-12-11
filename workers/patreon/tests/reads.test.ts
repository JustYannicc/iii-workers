// What a patron reads on patreon.com that the API does not give an app: each function refuses with
// NotOffered naming the web sessions route, sends nothing to Patreon, and says it only reads.
import assert from "node:assert/strict";
import { test } from "node:test";

import { withConnect } from "connect/testing";
import { call } from "iii-effect";

import {
  checkPosts,
  getNotificationSettings,
  listBlocks,
  listPaymentMethods,
  listChats,
  listComments,
  listMessages,
  listNotifications,
  listPosts,
  listPurchases,
  NotOffered,
  searchCreators,
} from "../src/contracts.ts";
import { description, identity, served } from "./fixtures.ts";

await test("every read Patreon's API does not give refuses with NotOffered, and sends nothing", async () => {
  const { run, sent } = withConnect(served(), identity(), {
    service: description,
  });
  const results = await Promise.all([
    run(call(listPosts, { campaign_id: "101" })),
    run(call(checkPosts, {})),
    run(call(listComments, { post_id: "9" })),
    run(call(listMessages, {})),
    run(call(listChats, { campaign_id: "101" })),
    run(call(listPurchases, {})),
    run(call(listNotifications, {})),
    run(call(searchCreators, { query: "podcast" })),
    run(call(listBlocks, {})),
    run(call(getNotificationSettings, {})),
    run(call(listPaymentMethods, {})),
  ]);
  for (const result of results) {
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NotOffered
    );
    assert.equal(result.failure.service, "patreon");
    assert.match(result.failure.route, /signed-in web sessions route/u);
  }
  assert.equal(sent.length, 0);
});

await test("the reads say they change nothing; the posts check, which raises events, does not", () => {
  for (const contract of [
    listPosts,
    listComments,
    listMessages,
    listChats,
    listPurchases,
    listNotifications,
    searchCreators,
    listBlocks,
    getNotificationSettings,
    listPaymentMethods,
  ]) {
    assert.equal(contract.readOnly, true);
  }
  assert.notEqual(checkPosts.readOnly, true);
});
