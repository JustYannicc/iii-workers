// The console page's state (ui/src/state.ts) read as atoms over an in-memory console client: what
// it calls and when, what it says, and that a pasted address does not outlive its use.
import assert from "node:assert/strict";

import { Effect, Schema } from "effect";
import { AsyncResult, AtomRegistry } from "effect/reactivity";
import { failureOf } from "iii-effect-ui";
import { fakeConsole, typedFailure } from "iii-effect-ui/testing";
import { test } from "vitest";

import type { FeedProblem } from "../src/errors.ts";
import { listEpisodes } from "../src/own.contracts.ts";
import type { Feed } from "../src/own.contracts.ts";
import { allFree, importFile, importShown } from "../ui/src/import-state.ts";
import {
  addressAsked,
  adding,
  addTyped,
  asked,
  changeFeed,
  deleteFeed,
  episodes,
  feeds,
  findPodcasts,
  followFound,
  lookUp,
  moreEpisodes,
  moveTyped,
  opened,
  said,
  searchWords,
  typed,
} from "../ui/src/state.ts";
import {
  failureWords,
  feedWords,
  importFailureWords,
  importWords,
  looksFollowed,
  problemWords,
  searchNotice,
} from "../ui/src/words.ts";

const KEY = "k3y9f8e7d6c5b4a3f2e1";
const PASSWORD = "correct-horse-7";
const ADDRESS = `https://paid.example.com/rss/${KEY}`;
const GIVEN = { address: ADDRESS, password: PASSWORD, username: "ada" };
const TYPED = { ...GIVEN, open: false, signsIn: true };
const BLANK = {
  address: "",
  open: false,
  password: "",
  signsIn: false,
  username: "",
};

const feed = (
  id: string,
  more: Partial<typeof Feed.Type> = {}
): typeof Feed.Type => ({
  added_at: "2026-12-01T08:00:00.000Z",
  checked_at: "2026-12-24T08:00:00.000Z",
  description: "",
  episodes: 3,
  followed: true,
  host: "paid.example.com",
  id,
  medium: "podcast",
  private: false,
  title: `Show ${id}`,
  ...more,
});

/** A podcast that could not be read lately. */
const failing = (reason: FeedProblem) =>
  feed("a", {
    problem: { message: "", reason, since: "2026-12-24T08:00:00.000Z" },
  });

type Registry = ReturnType<typeof AtomRegistry.make>;

/** Whether the page holds a key anywhere: in an atom's value, or in the argument of a call. */
const holdsKey = (registry: Registry) => {
  for (const node of registry.getNodes().values()) {
    // No text for a value JSON has none for, such as undefined.
    const text = JSON.stringify(node.value()) ?? "";
    if (text.includes(KEY) || text.includes(PASSWORD)) {
      return true;
    }
  }
  return false;
};

test("the list reads again when a podcast changes, wherever it was changed", async () => {
  let shows = [feed("a")];
  const console = fakeConsole(() => ({ feeds: shows }));
  const registry = console.registry();
  registry.mount(feeds);
  const first = await Effect.runPromise(
    AtomRegistry.getResult(registry, feeds)
  );
  assert.deepEqual(
    first.feeds.map(({ id }) => id),
    ["a"]
  );
  shows = [feed("b"), feed("a", { followed: false })];
  await console.fire("podcasts::feeds::follow");
  const after = await Effect.runPromise(
    AtomRegistry.getResult(registry, feeds, { suspendOnWaiting: true })
  );
  assert.deepEqual(
    after.feeds.map(({ followed, id }) => [id, followed]),
    [
      ["b", true],
      ["a", false],
    ]
  );
  assert.deepEqual(console.observers.map(({ source }) => source).toSorted(), [
    "podcasts::feeds::follow",
    "podcasts::feeds::open",
    "podcasts::feeds::refresh",
    "podcasts::feeds::remove",
    "podcasts::feeds::resume",
    "podcasts::feeds::unfollow",
    "podcasts::on-feeds-change",
    "podcasts::read-due",
  ]);
});

test("typing a name asks nobody; submitting it searches once", async () => {
  const console = fakeConsole(() => ({
    left_out: 0,
    more: false,
    podcasts: [{ address: "https://open.example.com/rss", title: "Open" }],
  }));
  const registry = console.registry();
  registry.mount(findPodcasts);
  registry.mount(searchWords);
  for (const words of ["o", "op", "open"]) {
    registry.set(searchWords, words);
  }
  assert.deepEqual(console.calls, []);
  registry.set(findPodcasts, { query: registry.get(searchWords) });
  const found = await Effect.runPromise(
    AtomRegistry.getResult(registry, findPodcasts, { suspendOnWaiting: true })
  );
  assert.equal(found.podcasts[0]?.title, "Open");
  assert.equal(searchNotice(found), "");
  assert.deepEqual(console.calls, [
    { functionId: "podcasts::search", payload: { query: "open" } },
  ]);
});

test("the page distinguishes omitted matches from an empty search", () => {
  const notice = searchNotice({ left_out: 2, more: true, podcasts: [] });
  assert.match(notice, /2 matches without a feed address or title/u);
  assert.match(notice, /may be more/u);
  assert.match(
    searchNotice({ left_out: 0, more: false, podcasts: [] }),
    /Nothing found/u
  );
  const podcasts = [{ address: "https://open.example.com/rss", title: "Open" }];
  assert.equal(
    searchNotice({ left_out: 1, more: false, podcasts }),
    "1 match without a feed address or title"
  );
  assert.equal(
    searchNotice({ left_out: 0, more: true, podcasts }),
    "There may be more matches. Try a more specific name."
  );
});

test("an address typed as a name goes to its own field, and nowhere else", () => {
  const console = fakeConsole(() => ({
    left_out: 0,
    more: false,
    podcasts: [],
  }));
  const registry = console.registry();
  for (const atom of [lookUp, searchWords, typed, addressAsked]) {
    registry.mount<unknown>(atom);
  }
  registry.set(typed, { ...TYPED, open: true });
  registry.set(searchWords, ` ${ADDRESS} `);
  registry.set(lookUp, undefined);
  assert.deepEqual(console.calls, []);
  assert.deepEqual(
    [
      registry.get(typed),
      registry.get(searchWords),
      registry.get(addressAsked),
    ],
    [{ ...BLANK, address: ADDRESS }, "", "moved"]
  );
  // The next name is searched for, and the line about the address goes while the address stays.
  registry.set(searchWords, "night trains");
  registry.set(lookUp, undefined);
  assert.equal(registry.get(addressAsked), "asked");
  assert.equal(registry.get(typed).address, ADDRESS);
});

test("a podcast the search found is followed by its public address", async () => {
  const address = "https://open.example.com/rss";
  const console = fakeConsole(() => feed("a", { address }));
  const registry = console.registry();
  const following = followFound(address);
  registry.mount(following);
  registry.set(following, { anyway: false });
  await Effect.runPromise(
    AtomRegistry.getResult(registry, following, { suspendOnWaiting: true })
  );
  assert.deepEqual(console.calls, [
    {
      functionId: "podcasts::feeds::follow",
      payload: { address, public: true },
    },
  ]);
});

test("an address that failed stays in the field, and one that was followed is gone from the page", async () => {
  let refused = true;
  const console = fakeConsole((id) => {
    if (refused) {
      throw typedFailure(id, {
        _tag: "FeedRefused",
        host: "paid.example.com",
        reason: "sign_in_refused",
      });
    }
    return feed("a", { private: true });
  });
  const registry = console.registry();
  for (const atom of [adding, addTyped, typed, said]) {
    registry.mount<unknown>(atom);
  }
  registry.set(adding, true);
  registry.set(typed, TYPED);
  registry.set(addTyped, { anyway: false });
  const failure = await Effect.runPromise(
    Effect.flip(
      AtomRegistry.getResult(registry, addTyped, { suspendOnWaiting: true })
    )
  );
  assert.match(failureWords(failure), /did not accept/u);
  assert.deepEqual(registry.get(typed), TYPED);
  assert.equal(holdsKey(registry), true);
  assert.equal(registry.get(adding), true);

  refused = false;
  registry.set(addTyped, { anyway: false });
  await Effect.runPromise(
    AtomRegistry.getResult(registry, addTyped, { suspendOnWaiting: true })
  );
  assert.deepEqual(console.calls.at(-1), {
    functionId: "podcasts::feeds::add",
    payload: GIVEN,
  });
  assert.deepEqual(registry.get(typed), BLANK);
  assert.equal(registry.get(adding), false);
  assert.equal(registry.get(said), "You now follow Show a.");
  assert.equal(holdsKey(registry), false);
});

test("a typed address is sent as an open one only when the person said so, once", async () => {
  const address = "https://open.example.com/rss";
  const console = fakeConsole(() => feed("a", { address }));
  const registry = console.registry();
  registry.mount(addTyped);
  registry.mount(typed);
  registry.set(typed, { ...BLANK, address, open: true });
  registry.set(addTyped, { anyway: false });
  await Effect.runPromise(
    AtomRegistry.getResult(registry, addTyped, { suspendOnWaiting: true })
  );
  assert.deepEqual(console.calls, [
    { functionId: "podcasts::feeds::add", payload: { address, public: true } },
  ]);
  // The next address starts as a private one again.
  assert.deepEqual(registry.get(typed), BLANK);
});

test("an address called open that holds a key is said to be kept private", async () => {
  const console = fakeConsole(() => feed("a", { private: true }));
  const registry = console.registry();
  registry.mount(addTyped);
  registry.mount(said);
  registry.set(typed, { ...BLANK, address: ADDRESS, open: true });
  registry.set(addTyped, { anyway: false });
  await Effect.runPromise(
    AtomRegistry.getResult(registry, addTyped, { suspendOnWaiting: true })
  );
  assert.equal(
    registry.get(said),
    "You now follow Show a. It is kept private. If it is free after all, open it in the list and say so."
  );
});

test("what was said of one list is not said of the next", () => {
  const registry = fakeConsole(() => ({})).registry();
  registry.mount(allFree);
  registry.set(importShown, true);
  registry.set(allFree, true);
  registry.set(importShown, false);
  registry.set(importShown, true);
  assert.equal(registry.get(allFree), false);
});

test("a sign-in that is not shown any more is not sent", async () => {
  const console = fakeConsole(() => feed("a"));
  const registry = console.registry();
  registry.mount(addTyped);
  registry.mount(typed);
  registry.set(typed, { ...TYPED, signsIn: false });
  registry.set(addTyped, { anyway: false });
  await Effect.runPromise(
    AtomRegistry.getResult(registry, addTyped, { suspendOnWaiting: true })
  );
  assert.deepEqual(console.calls, [
    { functionId: "podcasts::feeds::add", payload: { address: ADDRESS } },
  ]);
});

test("a podcast that looks like a followed one is followed too when the person says so", async () => {
  const console = fakeConsole(() => feed("b"));
  const registry = console.registry();
  registry.mount(addTyped);
  registry.mount(typed);
  registry.set(typed, { ...BLANK, address: ADDRESS });
  registry.set(addTyped, { anyway: true });
  await Effect.runPromise(
    AtomRegistry.getResult(registry, addTyped, { suspendOnWaiting: true })
  );
  assert.deepEqual(console.calls[0]?.payload, {
    address: ADDRESS,
    anyway: true,
  });
  const refusal = { _tag: "AlreadyFollowed", feed_id: "a", title: "Show a" };
  assert.equal(looksFollowed({ ...refusal, same_address: false }), true);
  assert.equal(looksFollowed({ ...refusal, same_address: true }), false);
});

test("closing the sheet forgets a typed address", () => {
  const registry = fakeConsole(() => ({})).registry();
  registry.mount(adding);
  registry.mount(typed);
  registry.set(adding, true);
  registry.set(typed, TYPED);
  registry.set(adding, false);
  assert.deepEqual(registry.get(typed), BLANK);
  assert.equal(holdsKey(registry), false);
});

test("an address is not sent while the console is disconnected, and stays in the field", async () => {
  const console = fakeConsole(() => feed("a"), { state: "reconnecting" });
  const registry = console.registry();
  registry.mount(addTyped);
  registry.mount(typed);
  registry.set(typed, TYPED);
  registry.set(addTyped, { anyway: false });
  const failure = await Effect.runPromise(
    Effect.flip(
      AtomRegistry.getResult(registry, addTyped, { suspendOnWaiting: true })
    )
  );
  assert.match(failureWords(failure), /nothing was sent/u);
  assert.deepEqual(console.calls, []);
  assert.deepEqual(registry.get(typed), TYPED);
});

test("a podcast moves to the typed address, which is forgotten after", async () => {
  const console = fakeConsole(() => feed("a", { private: true }));
  const registry = console.registry();
  for (const atom of [asked, moveTyped, typed]) {
    registry.mount<unknown>(atom);
  }
  registry.set(asked, { feed: feed("a"), what: "move" });
  // Private until said otherwise, though the podcast is a free one.
  assert.deepEqual(registry.get(typed), BLANK);
  registry.set(typed, { ...BLANK, address: ` ${ADDRESS} ` });
  registry.set(moveTyped, { id: "a" });
  await Effect.runPromise(
    AtomRegistry.getResult(registry, moveTyped, { suspendOnWaiting: true })
  );
  assert.deepEqual(console.calls, [
    {
      functionId: "podcasts::feeds::move",
      payload: { address: ADDRESS, id: "a" },
    },
  ]);
  assert.equal(registry.get(asked), undefined);
  assert.equal(holdsKey(registry), false);
});

test("an import says how many were added, already there and unusable", async () => {
  const console = fakeConsole(() => ({
    added: 12,
    already: 3,
    stopped: 2,
    unusable: 1,
  }));
  const registry = console.registry();
  registry.mount(importFile);
  const opml = `<opml><body><outline xmlUrl="${ADDRESS}"/></body></opml>`;
  registry.set(importFile, {
    file: new File([opml], "podcasts.opml"),
    open: true,
  });
  const counts = await Effect.runPromise(
    AtomRegistry.getResult(registry, importFile, { suspendOnWaiting: true })
  );
  assert.deepEqual(console.calls, [
    { functionId: "podcasts::feeds::import", payload: { opml, public: true } },
  ]);
  assert.deepEqual(importWords(counts), [
    "12 added. Their episodes appear within minutes.",
    "3 already in your list.",
    "2 kept and not followed, under Show unfollowed.",
    "1 could not be used.",
  ]);
  assert.equal(holdsKey(registry), false);
});

test("a file too large to be a list of podcasts is not sent", async () => {
  const console = fakeConsole(() => ({}));
  const registry = console.registry();
  registry.mount(importFile);
  registry.set(importFile, {
    file: new File(["x".repeat(5_000_001)], "big.opml"),
    open: false,
  });
  const failure = await Effect.runPromise(
    Effect.flip(
      AtomRegistry.getResult(registry, importFile, { suspendOnWaiting: true })
    )
  );
  assert.match(importFailureWords(failure), /too large/u);
  assert.deepEqual(console.calls, []);
});

test("checking a podcast says what it found, and unfollowing says its episodes stay", async () => {
  const console = fakeConsole((id) =>
    id === "podcasts::feeds::refresh"
      ? { changed: 0, feed: feed("a"), new: 2 }
      : feed("a", { followed: false })
  );
  const registry = console.registry();
  const change = changeFeed("a");
  registry.mount(change);
  registry.mount(said);
  registry.set(change, "check");
  assert.equal(
    await Effect.runPromise(
      AtomRegistry.getResult(registry, change, { suspendOnWaiting: true })
    ),
    "2 new episodes."
  );
  registry.set(change, "unfollow");
  await Effect.runPromise(
    AtomRegistry.getResult(registry, change, { suspendOnWaiting: true })
  );
  assert.equal(
    registry.get(said),
    "You no longer follow Show a. Its episodes are kept."
  );
  assert.deepEqual(
    console.calls.map(({ functionId }) => functionId),
    ["podcasts::feeds::refresh", "podcasts::feeds::unfollow"]
  );
});

test("a podcast's sheet gives way to the dialog asked from it, and closes once it is unfollowed", async () => {
  const console = fakeConsole(() => feed("a", { followed: false }));
  const registry = console.registry();
  const change = changeFeed("a");
  for (const atom of [opened, asked, change]) {
    registry.mount<unknown>(atom);
  }
  registry.set(opened, "a");
  registry.set(asked, { feed: feed("a"), what: "delete" });
  assert.equal(registry.get(opened), undefined);
  registry.set(opened, "a");
  registry.set(change, "unfollow");
  await Effect.runPromise(
    AtomRegistry.getResult(registry, change, { suspendOnWaiting: true })
  );
  assert.equal(registry.get(opened), undefined);
});

test("a podcast that could not be followed again is not said to be", async () => {
  const console = fakeConsole(() => ({
    ...failing("same_address"),
    followed: false,
  }));
  const registry = console.registry();
  const change = changeFeed("a");
  registry.mount(change);
  registry.mount(said);
  registry.set(change, "follow");
  const words = await Effect.runPromise(
    AtomRegistry.getResult(registry, change, { suspendOnWaiting: true })
  );
  assert.match(words, /leads to a feed you already follow/u);
  assert.equal(registry.get(said), "");
});

test("a podcast is deleted with the title the person read, and the dialog closes", async () => {
  const console = fakeConsole(() => ({ id: "a" }));
  const registry = console.registry();
  registry.mount(asked);
  registry.mount(deleteFeed);
  registry.set(asked, { feed: feed("a"), what: "delete" });
  registry.set(deleteFeed, { id: "a", title: "Show a" });
  await Effect.runPromise(
    AtomRegistry.getResult(registry, deleteFeed, { suspendOnWaiting: true })
  );
  assert.deepEqual(console.calls, [
    {
      functionId: "podcasts::feeds::remove",
      payload: { id: "a", title: "Show a" },
    },
  ]);
  assert.equal(registry.get(asked), undefined);
});

test("more episodes follow the first twenty", async () => {
  const all = Array.from({ length: 30 }, (_, at) => ({
    feed_id: "a",
    id: `e${at}`,
    private: false,
    show: "Show a",
    title: `Episode ${at}`,
  }));
  const console = fakeConsole((_id, payload) => {
    const { limit = 0 } = Schema.decodeUnknownSync(listEpisodes.input)(payload);
    return {
      episodes: all.slice(0, limit),
      next_cursor: limit < all.length ? "next" : null,
    };
  });
  const registry = console.registry();
  const shown = episodes("a");
  registry.mount(shown);
  registry.mount(moreEpisodes);
  const first = await Effect.runPromise(
    AtomRegistry.getResult(registry, shown)
  );
  assert.deepEqual([first.episodes.length, first.more], [20, true]);
  registry.set(moreEpisodes, "a");
  const second = await Effect.runPromise(
    AtomRegistry.getResult(registry, shown, { suspendOnWaiting: true })
  );
  assert.deepEqual([second.episodes.length, second.more], [30, false]);
});

test("a list that cannot be read says so without the engine's words", async () => {
  const console = fakeConsole(() => {
    throw new Error("database: relation podcasts_feeds is locked");
  });
  const registry = console.registry();
  registry.mount(feeds);
  await Effect.runPromise(Effect.flip(AtomRegistry.getResult(registry, feeds)));
  const result = registry.get(feeds);
  assert.equal(AsyncResult.isFailure(result), true);
  assert.equal(
    failureWords(failureOf(result)),
    "That did not work. Try again in a moment."
  );
});

test("a podcast already in the list says whether to follow it again", () => {
  const already = { _tag: "AlreadyFollowed", feed_id: "a", title: "Show a" };
  assert.equal(failureWords(already), "Show a is already in your list.");
  assert.equal(
    failureWords(already, new Set(["a"])),
    "You stopped following Show a. Follow it again from your list."
  );
});

test("a row says how much there is and how new it is, and what to do about a problem", () => {
  const now = new Date("2026-12-24T12:00:00.000Z");
  assert.equal(
    feedWords(
      feed("a", { author: "Ada", latest_at: "2026-12-24T09:00:00.000Z" }),
      now
    ),
    "Ada · 3 episodes · newest 3 hours ago"
  );
  assert.match(
    problemWords(failing("gone")) ?? "",
    /choose Change address\.$/u
  );
  assert.match(problemWords(failing("timeout")) ?? "", /iii keeps trying\.$/u);
  assert.equal(problemWords(feed("a")), undefined);
});

test("an unfollowed podcast says the show is followed under another address, and no older problem", () => {
  assert.equal(
    problemWords({ ...failing("same_show"), followed: false }),
    "This looks like a show you already follow from another address. Choose Follow again to have both."
  );
  assert.equal(
    problemWords({ ...failing("same_address"), followed: false }),
    "This address leads to a feed you already follow, so iii reads it only once."
  );
  assert.equal(
    problemWords({ ...failing("timeout"), followed: false }),
    undefined
  );
});
