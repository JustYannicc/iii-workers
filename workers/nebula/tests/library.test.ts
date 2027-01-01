import assert from "node:assert/strict";

import { call } from "iii-effect";
import { test } from "vitest";
import { check } from "web-sessions/contracts";
import type { Pages } from "web-sessions/testing";

import {
  NotOffered,
  ServiceFailed,
  watchingAddToList,
  watchingListItems,
  watchingLists,
  watchingRemoveFromList,
  watchingSubscriptions,
} from "../src/contracts.ts";
import { home } from "../src/service.ts";
import { watchLater } from "../src/site.ts";
import { start } from "./harness.ts";

// Synthetic markup from Nebula's public Library, SignIn, PodcastEpisodeBandLoading
// and index bundles. The Library uses a main heading and listitem cards. The link
// wraps the thumbnail title on cards, and carries the title on saved episodes.
const page = (name: string, content: string, overlay = "") =>
  `<html><body><main><a href="/library">Back</a><h1>${name}</h1>${content}</main>${overlay}</body></html>`;
const card = (path: string, title: string) =>
  `<div role="listitem"><a href="${path}"><h3 data-thumbnail-title title="${title}">${title}</h3></a></div>`;
const form =
  '<form><input id="input-email"><input type="password" id="input-password"><button>Sign in</button></form>';
const library: Pages = {
  "/login": form,
  "/library/watch-later": ({ account }) =>
    account === undefined
      ? page("Watch Later", form)
      : page(
          "Watch Later",
          card(`/videos/${account}`, "First") + card("/videos/second", "Second")
        ),
  "/library/followed-channels": page(
    "Followed Channels",
    card("/creator", "Creator")
  ),
  "/library/followed-podcasts": page(
    "Followed Podcasts",
    card("/show", "Show")
  ),
  "/library/saved-episodes": page(
    "Saved Episodes",
    '<div role="listitem"><a title="Pilot" href="/show/pilot">Pilot</a></div>'
  ),
};

test("list discovery checks the default account and reports read-only sections", async ({
  onTestFinished,
}) => {
  const h = await start(library);
  onTestFinished(h.close);
  const lists = await h.run(call(watchingLists, {}));
  assert.ok(lists._tag === "Success");
  assert.equal(lists.success.account, "personal");
  assert.deepEqual(
    lists.success.lists.map(({ id, editable }) => [id, editable]),
    [
      ["watch-later", false],
      ["followed-channels", false],
      ["saved-podcast-episodes", false],
      ["followed-podcasts", false],
    ]
  );
});

const list = "watch-later";

// Long, and with a part that is neither a word nor a number, so web-sessions withholds it.
const slug = "the-layover-we-played-tag-across-the-1990s";
const one = card(`/videos/${slug}`, "The Layover");
const two = card(`/videos/${slug}-2`, "The Layover");

test("only direct links count towards pages, even as same-title cards move or disappear", async ({
  onTestFinished,
}) => {
  const first = card("/videos/valid", "The Layover");
  const second = card("/videos/second", "The Layover");
  let cards = one + first + two + second;
  const h = await start({
    [watchLater.path]: () => page("Watch Later", cards),
  });
  onTestFinished(h.close);
  const initial = await h.run(call(watchingListItems, { list, limit: 1 }));
  assert.ok(initial._tag === "Success");
  assert.equal(initial.success.next_cursor, "1");
  assert.equal(initial.success.entries[0]?.item.id, "videos/valid");
  assert.equal(initial.success.incomplete?.code, "unavailable");
  assert.match(initial.success.incomplete.reason, /are missing.*: 2$/u);
  cards = two + first + second;
  const next = await h.run(
    call(watchingListItems, { list, cursor: "1", limit: 1 })
  );
  assert.ok(next._tag === "Success");
  assert.equal(next.success.next_cursor, null);
  assert.equal(next.success.entries[0]?.item.id, "videos/second");
  cards = second + two + first + one;
  const result = await h.run(call(watchingListItems, { list }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.entries.map(({ item }) => [item.id, item.url]),
    [
      ["videos/second", `${home}/videos/second`],
      ["videos/valid", `${home}/videos/valid`],
    ]
  );
  const lists = await h.run(call(watchingLists, {}));
  assert.ok(lists._tag === "Success");
});

test("a long title of words and short numbers keeps its link", async ({
  onTestFinished,
}) => {
  const id = "videos/jetlag-ep-8-the-layover-we-played-tag-across-europe";
  const h = await start({
    [watchLater.path]: page("Watch Later", card(`/${id}`, "The Layover")),
  });
  onTestFinished(h.close);
  const result = await h.run(call(watchingListItems, { list }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.entries.map(({ item }) => [item.id, item.url]),
    [[id, `${home}/${id}`]]
  );
  assert.equal(result.success.incomplete, undefined);
});

test("a Library with only withheld links still offers its lists and never looks empty", async ({
  onTestFinished,
}) => {
  const h = await start({ [watchLater.path]: page("Watch Later", one + two) });
  onTestFinished(h.close);
  const lists = await h.run(call(watchingLists, {}));
  assert.ok(lists._tag === "Success");
  assert.equal(lists.success.lists[0]?.id, list);
  const result = await h.run(call(watchingListItems, { list }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceFailed
  );
  assert.equal(result.failure.code, "unavailable");
  assert.match(result.failure.reason, /withheld/u);
});

test("subscriptions combine readable links before deciding whether all were withheld", async ({
  onTestFinished,
}) => {
  const hidden = card(`/${slug}`, "Creator");
  const h = await start({
    "/library/followed-channels": page("Followed Channels", hidden),
    "/library/followed-podcasts": ({ account }) =>
      page(
        "Followed Podcasts",
        account === "work" ? hidden : card("/show", "Show")
      ),
  });
  onTestFinished(h.close);
  const mixed = await h.run(call(watchingSubscriptions, {}));
  assert.ok(mixed._tag === "Success");
  assert.deepEqual(
    mixed.success.subscriptions.map(({ id }) => id),
    ["show"]
  );
  assert.match(mixed.success.incomplete?.reason ?? "", /are missing.*: 1$/u);
  const none = await h.run(call(watchingSubscriptions, { account: "work" }));
  assert.ok(none._tag === "Failure" && none.failure instanceof ServiceFailed);
  assert.equal(none.failure.code, "unavailable");
});

test.for([
  card("/videos/valid", "Valid"),
  '<div><div></div><div>Could not load videos</div><a href="/explore/videos">Browse videos</a></div>',
])(
  "the login form outranks stale Watch Later markup in the session probe (%#)",
  async (content, { onTestFinished }) => {
    const h = await start({
      [watchLater.path]: page("Watch Later", content, form),
    });
    onTestFinished(h.close);
    const answer = await h.run(
      call(check, { site: "nebula", account: "personal" })
    );
    assert.ok(answer._tag === "Success");
    assert.equal(answer.success.state, "needs_person");
  }
);

test("the Library shell alone does not confirm a session", async ({
  onTestFinished,
}) => {
  const h = await start({
    [watchLater.path]: ({ account }) =>
      page(
        "Watch Later",
        account === "work" ? "" : card("/videos/second", "Second")
      ),
  });
  onTestFinished(h.close);
  const states = await Promise.all(
    ["work", "personal"].map(async (account) => {
      const answer = await h.run(call(check, { site: "nebula", account }));
      assert.ok(answer._tag === "Success");
      return answer.success.state;
    })
  );
  assert.deepEqual(states, ["needs_person", "connected"]);
});

test("zero cards with an unfamiliar message is a changed page", async ({
  onTestFinished,
}) => {
  const h = await start({
    [watchLater.path]: page(
      "Watch Later",
      '<div><div></div><div>Could not load videos</div><a href="/explore/videos">Browse videos</a></div>'
    ),
  });
  onTestFinished(h.close);
  const result = await h.run(call(watchingListItems, { list }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceFailed
  );
  assert.equal(result.failure.code, "unexpected");
});

test("Watch Later keeps page order and separates the default and named accounts", async ({
  onTestFinished,
}) => {
  const h = await start(library);
  onTestFinished(h.close);
  const first = await h.run(call(watchingListItems, { list, limit: 1 }));
  assert.ok(first._tag === "Success");
  assert.deepEqual(first.success, {
    account: "personal",
    entries: [
      {
        item: {
          account: "personal",
          id: "videos/personal",
          kind: "video",
          plays_in: "Nebula",
          service: "nebula",
          title: "First",
          url: `${home}/videos/personal`,
        },
      },
    ],
    next_cursor: "1",
  });
  const second = await h.run(
    call(watchingListItems, { list, cursor: "1", limit: 1 })
  );
  assert.ok(second._tag === "Success");
  assert.equal(second.success.entries[0]?.item.title, "Second");
  assert.equal(second.success.next_cursor, null);
  const other = await h.run(call(watchingListItems, { list, account: "work" }));
  assert.ok(other._tag === "Success");
  assert.equal(other.success.account, "work");
  assert.equal(other.success.entries[0]?.item.url, `${home}/videos/work`);
  assert.deepEqual(
    h.seen.map(({ account }) => account),
    ["personal", "personal", "work"]
  );
});

test("followed creators appear as items and subscriptions, including optional podcasts", async ({
  onTestFinished,
}) => {
  const h = await start(library);
  onTestFinished(h.close);
  const creators = await h.run(
    call(watchingListItems, { list: "followed-channels" })
  );
  assert.ok(creators._tag === "Success");
  assert.equal(creators.success.entries[0]?.item.title, "Creator");
  const followed = await h.run(
    call(watchingSubscriptions, { account: "work" })
  );
  assert.ok(followed._tag === "Success");
  assert.deepEqual(
    followed.success.subscriptions.map(({ account, kind, name, url }) => [
      account,
      kind,
      name,
      url,
    ]),
    [
      ["work", "channel", "Creator", `${home}/creator`],
      ["work", "show", "Show", `${home}/show`],
    ]
  );
  const saved = await h.run(
    call(watchingListItems, { list: "saved-podcast-episodes" })
  );
  assert.ok(saved._tag === "Success");
  assert.equal(saved.success.entries[0]?.item.kind, "episode");
  assert.equal(saved.success.entries[0]?.item.title, "Pilot");
});

test.for(["/library/saved-episodes", "/explore/videos", "/videos/valid"])(
  "a navigation or video link is not a saved episode (%s)",
  async (href, { onTestFinished }) => {
    const h = await start({
      "/library/saved-episodes": page(
        "Saved Episodes",
        `<div role="listitem"><a title="Browse" href="${href}">Browse</a><a title="Pilot" href="/show/pilot">Pilot</a></div>`
      ),
    });
    onTestFinished(h.close);
    const result = await h.run(
      call(watchingListItems, { list: "saved-podcast-episodes" })
    );
    assert.ok(
      result._tag === "Failure" && result.failure instanceof ServiceFailed
    );
    assert.equal(result.failure.code, "unexpected");
  }
);

test.for([
  ["/library/followed-channels", "Followed Channels", "/library"],
  ["/library/followed-podcasts", "Followed Podcasts", "/login"],
] as const)(
  "navigation links are not subscriptions (%#)",
  async ([path, heading, href], { onTestFinished }) => {
    const h = await start({
      ...library,
      [path]: page(heading, card(href, "Browse")),
    });
    onTestFinished(h.close);
    const result = await h.run(call(watchingSubscriptions, {}));
    assert.ok(
      result._tag === "Failure" && result.failure instanceof ServiceFailed
    );
    assert.equal(result.failure.code, "unexpected");
  }
);

test("podcasts disabled excludes both podcast pages", async ({
  onTestFinished,
}) => {
  const h = await start(library, false);
  onTestFinished(h.close);
  const followed = await h.run(call(watchingSubscriptions, {}));
  assert.ok(followed._tag === "Success");
  assert.equal(followed.success.subscriptions.length, 1);
  const saved = await h.run(
    call(watchingListItems, { list: "saved-podcast-episodes" })
  );
  assert.ok(saved._tag === "Failure" && saved.failure instanceof ServiceFailed);
  assert.equal(saved.failure.code, "not_found");
  assert.deepEqual(
    h.seen.map(({ path }) => path),
    ["/library/followed-channels"]
  );
});

test("an expired session offers Connect's link and leaves the other account alone", async ({
  onTestFinished,
}) => {
  const h = await start(library);
  onTestFinished(h.close);
  h.signOut("work");
  const expired = await h.run(
    call(watchingListItems, { list, account: "work" })
  );
  assert.ok(
    expired._tag === "Failure" && expired.failure instanceof ServiceFailed
  );
  assert.equal(expired.failure.code, "sign_in_required");
  assert.ok(expired.failure.sign_in_url !== undefined);
  const lists = await h.run(call(watchingLists, { account: "work" }));
  assert.ok(lists._tag === "Failure" && lists.failure instanceof ServiceFailed);
  assert.equal(lists.failure.code, "sign_in_required");
  const other = await h.run(call(watchingListItems, { list }));
  assert.ok(other._tag === "Success");
  assert.equal(other.success.account, "personal");
});

test("only an explicit empty state counts as an empty page", async ({
  onTestFinished,
}) => {
  const h = await start({
    "/library/watch-later": ({ account }) =>
      page(
        "Watch Later",
        account === "work"
          ? '<div><div></div><div>Videos added to Watch Later will appear here</div><a href="/explore/videos">Browse videos</a></div>'
          : card("/videos/valid", "Valid") + card("/unexpected", "Broken")
      ),
  });
  onTestFinished(h.close);
  const confirmed = await h.run(
    call(check, { site: "nebula", account: "work" })
  );
  assert.ok(confirmed._tag === "Success");
  assert.equal(confirmed.success.state, "connected");
  const empty = await h.run(call(watchingListItems, { list, account: "work" }));
  assert.ok(empty._tag === "Success");
  assert.deepEqual(empty.success.entries, []);
  const bad = await h.run(call(watchingListItems, { list }));
  assert.ok(bad._tag === "Failure" && bad.failure instanceof ServiceFailed);
  assert.equal(bad.failure.code, "unexpected");
  assert.ok(!bad.failure.message.includes("Broken"));
});

test("neither list write opens a tab", async ({ onTestFinished }) => {
  const h = await start(library);
  onTestFinished(h.close);
  const results = await Promise.all(
    [watchingAddToList, watchingRemoveFromList].map(async (spec) => {
      assert.equal(spec.onBehalf, "nobody_else");
      assert.match(spec.refuses, /not implemented/u);
      return await h.run(call(spec, { list, item_id: "videos/example" }));
    })
  );
  for (const result of results) {
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NotOffered
    );
    assert.match(result.failure.reason, /not implemented/u);
  }
  assert.deepEqual(h.seen, []);
});
