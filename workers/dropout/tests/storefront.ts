import assert from "node:assert/strict";

import { AccountNotFound, getAccount } from "connect/contracts";
import { withConnect } from "connect/testing";
import { Effect, Layer } from "effect";
import { call, implement, serve } from "iii-effect";
import { withWebSessions } from "web-sessions/testing";
import type { Pages } from "web-sessions/testing";

import {
  ServiceFailed,
  watchingLists,
  watchingListItems,
} from "../src/contracts.ts";
import { dropoutLive, watchingLive } from "../src/functions.ts";
import { web } from "../src/service.ts";
import { settings } from "../src/settings.ts";
import { dropout, myList, watching, storefront } from "../src/site.ts";

// Dropout's public Series and New Releases collections show these cards and paging links.
// Continue Watching shows the empty grid. The signed-in menu follows the site stylesheet.
export const member =
  '<nav class="user-dropdown"><span class="user-profile-name">Viewer</span></nav>';
export const grid = (title: string, items: string, more = "") =>
  `${member}<h1 class="collection-title">${title}</h1><section class="collection-container"><ul class="js-load-more-items-container">${items}</ul>${more}</section><footer class="footer--site"></footer>`;
export const card = (title: string, href: string, kind = "series") =>
  `<li class="js-collection-item item-type-${kind}"><a class="browse-item-link" href="${href}"></a><div class="browse-item-title"><strong>${title}</strong></div></li>`;
export const guest = '<a class="signin-link" href="/login">Sign In</a>';
export const pages: Pages = {
  [myList]: ({ account, query }) => {
    if (account === undefined) {
      return guest;
    }
    if (query.page === "2") {
      return grid("My List", card("Final", "/last"));
    }
    return grid(
      "My List",
      card(account, "/sample") +
        card("Next", `${storefront}/sample/videos/next`, "video"),
      `<a class="js-load-more-link" href="${myList}?page=2">More</a>`
    );
  },
  [watching]: ({ account }) =>
    account === undefined ? guest : grid("Continue Watching", ""),
};

// Use Connect's account response beside the real web-sessions functions on the same test worker.
const connect = withConnect(
  Layer.empty,
  { body: {}, status: 200 },
  {
    account: { account: "home" },
    service: web.service,
  }
);
const lookup = implement(getAccount, (input) =>
  Effect.gen(function* findAccount() {
    if (input.account === "unknown") {
      return yield* new AccountNotFound({
        account: input.account,
        available: ["home", "second"],
        service: input.service,
        sign_in_url: "connect",
      });
    }
    const result = yield* Effect.promise(
      async () => await connect.run(call(getAccount, input))
    );
    assert.ok(result._tag === "Success");
    if (input.account === "disconnected") {
      return { ...result.success, status: "needs_sign_in" as const };
    }
    return result.success;
  })
);

export const open = async (
  given: Pages = pages,
  profiles: Record<string, string> = {}
) =>
  await withWebSessions(dropout, given, {
    accounts: ["home", "second", "disconnected"],
    functions: serve(lookup, ...watchingLive, ...dropoutLive).pipe(
      Layer.provide(settings.of({ profiles }))
    ),
  });

/** Reading My List fails with `code`, while naming the lists asks nothing of the page. */
export const expectReadToFail = async (
  h: Awaited<ReturnType<typeof open>>,
  code: string
) => {
  const named = await h.run(call(watchingLists, {}));
  assert.ok(named._tag === "Success");
  assert.deepEqual(h.seen, []);
  const result = await h.run(call(watchingListItems, { list: "my-list" }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceFailed
  );
  assert.equal(result.failure.code, code);
  if (code !== "unexpected") {
    assert.ok(result.failure.sign_in_url !== undefined);
  }
};
