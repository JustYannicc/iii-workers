// A paid show's address is the person's key to it. Wherever it could turn up, it must not: the
// database, an answer, an event, a failure, a wide event. It is only in iii's secrets.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { Effect, Layer, Result } from "effect";
import { call, eventText, serve as serving, testLayer } from "iii-effect";
import { fire } from "iii-effect-adapters/testing/schedule";
import { test } from "vitest";

import { looksLikeAddress } from "../src/address-like.ts";
import { holdsKey, sameness, siteOf } from "../src/addresses.ts";
import {
  add,
  episodeItem,
  follow,
  getEpisode,
  importFeeds,
  listEpisodes,
  listFeeds,
  move,
  openFeed,
  refresh,
  remove,
  resume,
  search,
  unfollow,
} from "../src/contracts.ts";
import { searchLive } from "../src/directory.ts";
import { newSince } from "../src/episodes.ts";
import { readDue } from "../src/feeds.ts";
import { keysOf } from "../src/keys.ts";
import { plain } from "../src/text.ts";
import { day, podcastHost, podcasts, rss } from "./harness.ts";

const KEY = "k3y9f8e7d6c5b4a3f2e1";
const NEW_KEY = "another0key1of2theirs";
/** A show's id is often made of its feed's address, so it can confirm a guess of one. */
const SHOW = "917393e3-1b1e-5cef-ace4-edaa54e1f810";
const PASSWORD = "correct-horse-7";
const FILE_KEY = "f1l3k3y0a9b8c7d6e5f4";

/** A paid feed as hosts write them: the key in its own address and in every file's. */
const paid = (guids: readonly string[], key = KEY) =>
  rss(
    guids.map((guid, at) => ({
      at: day(at),
      audio: `https://cdn.example.com/${guid}.mp3?token=${FILE_KEY}`,
      extra: `<link>https://shows.example.com/e?auth=${FILE_KEY}</link>
        <description>Thanks! Your feed: https://shows.example.com/rss/${key} or ${key}. More at https://shows.example.com/more</description>
        <itunes:image href="https://cdn.example.com/i.png?sig=${FILE_KEY}"/>
        <podcast:chapters url="https://cdn.example.com/c.json?token=${FILE_KEY}" type="application/json+chapters"/>`,
      guid,
    })),
    {
      channel: `<podcast:guid>${SHOW}</podcast:guid>`,
      title: "Members Only",
    }
  );

/** Everything in the database, as text. */
const written = (database: ReturnType<typeof podcasts>["database"]) =>
  JSON.stringify(
    ["podcasts_feeds", "podcasts_episodes"].map((table) =>
      database.prepare(`SELECT * FROM ${table}`).all()
    )
  );

const assertNoKey = (text: string, where: string) => {
  for (const secret of [KEY, NEW_KEY, PASSWORD, FILE_KEY, SHOW]) {
    assert.equal(text.includes(secret), false, `${where} holds a key`);
  }
};

test("a private feed's address is kept in secrets, and no key of it or its files anywhere else", async () => {
  const host = await podcastHost();
  const { database, events, run, store, vault } = podcasts();
  const { cursor } = await store(newSince(undefined));
  const path = `/rss/${KEY}`;
  host.pages.set(path, { body: paid(["one"]) });
  const result = Result.getOrThrow(
    await run(
      Effect.gen(function* result() {
        const feed = yield* call(add, {
          address: host.at(path),
          password: PASSWORD,
          username: "listener",
        });
        const { episodes } = yield* call(listEpisodes, {});
        return {
          episode: yield* call(getEpisode, { id: episodes[0]?.id ?? "" }),
          episodes,
          feed,
          feeds: yield* call(listFeeds, {}),
        };
      })
    )
  );
  assert.equal(result.feed.private, true);
  assert.equal(result.feed.address, undefined);
  assert.equal(result.episode.media[0]?.url, undefined);
  assert.equal(result.episode.media[0]?.type, "audio/mpeg");
  assert.match(result.episode.summary, /More at shows\.example\.com/u);
  assertNoKey(JSON.stringify(result), "an answer");
  assertNoKey(written(database), "the database");
  // Its host was asked with the sign-in.
  assert.equal(
    host.asked[0]?.headers.authorization,
    `Basic ${Buffer.from(`listener:${PASSWORD}`).toString("base64")}`
  );
  assert.deepEqual([...vault.keys()].toSorted(), [
    `podcasts.feed.${result.feed.id}`,
    "podcasts.marks-key",
  ]);
  // Whoever has the database can check no guess of an address or a guid against it.
  for (const guess of [host.at(path), "one"]) {
    const mark = createHash("sha256")
      .update(JSON.stringify([URL.canParse(guess) ? sameness(guess) : guess]))
      .digest("hex");
    assert.equal(written(database).includes(mark), false);
  }

  // It is read again from the kept address; a new episode's report names ids only.
  host.pages.set(path, { body: paid(["one", "two"]) });
  database.exec("UPDATE podcasts_feeds SET next_ms = 0");
  const reported = Result.getOrThrow(
    await run(Effect.andThen(fire(readDue), call(listEpisodes, {})))
  );
  assert.equal(reported.episodes.length, 2);
  const { changes } = await store(newSince(cursor));
  assert.deepEqual(
    changes.map((each) => Object.keys(each).toSorted()),
    [["episode_id", "event_id", "feed_id", "published_at"]]
  );
  assertNoKey(written(database), "the database after a second read");
  assertNoKey(eventText(events), "a wide event");
});

test("a failure of a private feed names its host and no more", async () => {
  const host = await podcastHost();
  const { events, run, vault } = podcasts();
  const failures = Result.getOrThrow(
    await run(
      Effect.forEach([401, 404, 500], (status) =>
        Effect.suspend(() => {
          host.pages.set(`/rss/${KEY}`, { body: KEY, status });
          return Effect.flip(
            call(add, { address: host.at(`/rss/${KEY}`), password: PASSWORD })
          );
        })
      )
    )
  );
  for (const failure of failures) {
    assert.equal(failure._tag, "FeedRefused");
    assertNoKey(JSON.stringify(failure) + failure.message, "a failure");
  }
  const nowhere = Result.getOrThrow(
    await run(
      Effect.flip(call(add, { address: `http://127.0.0.1:1/rss/${KEY}` }))
    )
  );
  assert.equal(nowhere._tag === "FeedRefused" && nowhere.reason, "unreachable");
  assertNoKey(JSON.stringify(nowhere) + nowhere.message, "a failure");
  assertNoKey(eventText(events), "a wide event");
  // Nothing was followed, so nothing is kept.
  assert.equal(
    [...vault.keys()].some((name) => name.includes("feed")),
    false
  );
});

test("an agent may not hand over an address that plainly holds a key, but may name a secret", async () => {
  const host = await podcastHost();
  const { run, vault } = podcasts();
  host.pages.set(`/feed?auth=${KEY}`, { body: paid(["one"]) });
  const refused = Result.getOrThrow(
    await run(
      Effect.flip(call(follow, { address: host.at(`/feed?auth=${KEY}`) }))
    )
  );
  assert.equal(refused._tag, "PrivateAddress");
  assertNoKey(refused.message, "the refusal");
  assert.equal(host.asked.length, 0);
  vault.set("MY_SHOW", host.at(`/feed?auth=${KEY}`));
  const feed = Result.getOrThrow(
    await run(call(follow, { secret: "secret://MY_SHOW" }))
  );
  assert.equal(feed.private, true);
  // Removing the feed leaves the person's own secret alone.
  await run(call(remove, { id: feed.id, title: feed.title }));
  assert.deepEqual([...vault.keys()].toSorted(), [
    "MY_SHOW",
    "podcasts.marks-key",
  ]);
});

test("a secret that is no feed's address, or another worker's, is not sent anywhere", async () => {
  const { run, vault } = podcasts();
  vault.set("API_KEY", KEY);
  // One with dots reads as a host's name to whoever is not careful.
  vault.set("JWT", `${KEY}.${KEY}.${KEY}`);
  const refused = Result.getOrThrow(
    await run(
      Effect.all(
        ["API_KEY", "JWT", "NOT_THERE"].map((secret) =>
          Effect.flip(call(follow, { secret }))
        )
      )
    )
  );
  assert.deepEqual(
    refused.map((each) => each._tag === "FeedRefused" && each.reason),
    ["address_missing", "address_missing", "address_missing"]
  );
});

test("the sign-in goes to the feed's own host, not to one it redirects to", async () => {
  const host = await podcastHost();
  const other = await podcastHost();
  const { run } = podcasts();
  host.pages.set("/feed.xml", {
    headers: { location: other.at("/feed.xml") },
    status: 302,
  });
  other.pages.set("/feed.xml", { body: paid(["one"]) });
  await run(
    call(add, {
      address: host.at("/feed.xml"),
      password: PASSWORD,
      username: "l",
    })
  );
  assert.notEqual(host.asked[0]?.headers.authorization, undefined);
  assert.equal(other.asked[0]?.headers.authorization, undefined);
});

test("a moved private feed keeps its episodes, and its new address replaces the old", async () => {
  const host = await podcastHost();
  const { database, run, vault } = podcasts();
  host.pages.set(`/rss/${KEY}`, { body: paid(["one"]) });
  host.pages.set(`/rss/${NEW_KEY}`, { body: paid(["one", "two"], NEW_KEY) });
  const moved = Result.getOrThrow(
    await run(
      Effect.gen(function* moved() {
        const { id } = yield* call(add, { address: host.at(`/rss/${KEY}`) });
        const before = yield* call(listEpisodes, {});
        // A wrong address changes nothing.
        yield* Effect.flip(call(move, { address: host.at("/none"), id }));
        const feed = yield* call(move, {
          address: host.at(`/rss/${NEW_KEY}`),
          id,
        });
        return { after: yield* call(listEpisodes, {}), before, feed };
      })
    )
  );
  assert.equal(moved.feed.episodes, 2);
  assert.equal(moved.after.episodes[1]?.id, moved.before.episodes[0]?.id);
  // The old address stays in the secret alone, so its key is still known in the feed's notes.
  assert.deepEqual(
    JSON.parse(vault.get(`podcasts.feed.${moved.feed.id}`) ?? ""),
    {
      former: [{ url: host.at(`/rss/${KEY}`) }],
      url: host.at(`/rss/${NEW_KEY}`),
    }
  );
  assertNoKey(written(database), "the database");
});

const itemOf = (feed_id: string) =>
  Effect.gen(function* reading() {
    const { episodes } = yield* call(listEpisodes, { feed_id });
    return yield* call(episodeItem, { id: episodes[0]?.id ?? "" });
  });

test("a feed read once as a free one is hidden as soon as somebody calls it private", async () => {
  const host = await podcastHost();
  const { database, run, vault } = podcasts();
  host.pages.set("/show.xml", { body: rss([{ guid: "one" }]) });
  const address = host.at("/show.xml");
  const seen = Result.getOrThrow(
    await run(
      Effect.gen(function* calling() {
        const free = yield* call(follow, { address, once: true, public: true });
        const hidden = yield* call(add, { address });
        const { item } = yield* itemOf(hidden.id);
        // Kept under a name of the person's, and then under another.
        vault.set("OLD", host.at("/other.xml"));
        host.pages.set("/other.xml", {
          body: rss([{ guid: "x" }], { title: "Other" }),
        });
        const old = yield* call(follow, { once: true, secret: "OLD" });
        vault.delete("OLD");
        vault.set("NEW", host.at("/other.xml"));
        const renamed = yield* call(follow, { once: true, secret: "NEW" });
        const before = host.asked.length;
        yield* call(follow, { once: true, secret: "NEW" });
        // The same secret says nothing new, so a feed read just now is left alone.
        assert.equal(host.asked.length, before);
        return { free, hidden, item, old, renamed };
      })
    )
  );
  assert.equal(seen.free.address, address);
  assert.deepEqual(
    [seen.hidden.id, seen.hidden.private, seen.hidden.followed],
    [seen.free.id, true, true]
  );
  assert.equal(seen.hidden.address, undefined);
  assert.doesNotMatch(JSON.stringify(seen.item), /show\.xml|cdn\.example/u);
  assert.doesNotMatch(written(database), /show\.xml/u);
  assert.deepEqual(
    [seen.renamed.id, seen.renamed.problem, seen.renamed.followed],
    [seen.old.id, undefined, false]
  );
});

test("a free feed read once stays unfollowed when it is read once more as a private one", async () => {
  const host = await podcastHost();
  const { database, run, vault } = podcasts();
  host.pages.set("/show.xml", { body: rss([{ guid: "one" }]) });
  const address = host.at("/show.xml");
  vault.set("MINE", address);
  const { free, hidden } = Result.getOrThrow(
    await run(
      Effect.gen(function* calling() {
        return {
          free: yield* call(follow, { address, once: true, public: true }),
          hidden: yield* call(follow, { once: true, secret: "MINE" }),
        };
      })
    )
  );
  assert.deepEqual(
    [hidden.id, hidden.private, hidden.followed, hidden.address],
    [free.id, true, false, undefined]
  );
  assert.doesNotMatch(written(database), /show\.xml/u);
});

test("a free feed read once is hidden when an address that holds a key turns out to lead to it", async () => {
  const host = await podcastHost();
  const { database, run } = podcasts();
  host.pages.set("/open.xml", { body: rss([{ guid: "one" }]) });
  for (const [from, location] of [
    ["/start.xml", `/private/${KEY}.xml`],
    [`/private/${KEY}.xml`, "/open.xml"],
  ] as const) {
    host.pages.set(from, { headers: { location }, status: 301 });
  }
  const once = (path: string) =>
    call(follow, { address: host.at(path), once: true, public: true });
  const { free, hidden } = Result.getOrThrow(
    await run(
      Effect.gen(function* calling() {
        return {
          free: yield* once("/open.xml"),
          hidden: yield* once("/start.xml"),
        };
      })
    )
  );
  assert.deepEqual(
    [free.private, hidden.id, hidden.private, hidden.address],
    [false, free.id, true, undefined]
  );
  assert.doesNotMatch(written(database), /open\.xml/u);
});

test("a feed called private is hidden, also when it is then refused as a show followed already", async () => {
  const host = await podcastHost();
  const { database, run } = podcasts();
  const body = rss([{ guid: "one" }], {
    channel:
      "<podcast:guid>917393e3-1b1e-5cef-ace4-edaa54e1f810</podcast:guid>",
  });
  for (const path of ["/paid.xml", "/copy.xml", "/free.xml", "/mine.xml"]) {
    host.pages.set(path, { body });
  }
  const seen = Result.getOrThrow(
    await run(
      Effect.gen(function* refusing() {
        yield* call(add, { address: host.at("/paid.xml") });
        const copy = { address: host.at("/copy.xml") };
        yield* call(follow, { ...copy, once: true, public: true });
        const refused = yield* Effect.flip(call(add, copy));
        const { feeds } = yield* call(listFeeds, { unfollowed: true });
        return { feeds, refused };
      })
    )
  );
  assert.equal(seen.refused._tag, "AlreadyFollowed");
  assert.deepEqual(
    seen.feeds.map(({ address }) => address),
    [undefined, undefined]
  );
  assert.doesNotMatch(written(database), /copy\.xml/u);
  // The paid and the free edition are two: a private one stays so, whatever is said of it later.
  const other = podcasts();
  const editions = Result.getOrThrow(
    await other.run(
      Effect.gen(function* editions() {
        const address = host.at("/mine.xml");
        const { id } = yield* call(add, { address });
        yield* call(unfollow, { id });
        yield* call(follow, { address: host.at("/free.xml"), public: true });
        return yield* call(follow, { address, public: true });
      })
    )
  );
  assert.deepEqual([editions.private, editions.followed], [true, true]);
});

test("following a kept feed that is refused leaves its address and what is wrong with it as they were", async () => {
  const host = await podcastHost();
  const { run, vault } = podcasts();
  const body = rss([{ guid: "one" }], {
    channel:
      "<podcast:guid>917393e3-1b1e-5cef-ace4-edaa54e1f810</podcast:guid>",
  });
  for (const path of ["/kept.xml", "/now.xml", "/listed.xml", "/open.xml"]) {
    host.pages.set(path, { body });
  }
  const seen = Result.getOrThrow(
    await run(
      Effect.gen(function* refusing() {
        const kept = yield* call(add, { address: host.at("/kept.xml") });
        yield* call(unfollow, { id: kept.id });
        yield* call(add, { address: host.at("/now.xml") });
        vault.set("MINE", host.at("/kept.xml"));
        const secret = yield* Effect.flip(call(follow, { secret: "MINE" }));
        // An imported one that stopped as another feed of a followed show.
        yield* call(follow, { address: host.at("/open.xml"), public: true });
        const address = host.at("/listed.xml");
        yield* call(importFeeds, {
          opml: `<opml version="2.0"><body><outline text="A" xmlUrl="${address}"/></body></opml>`,
          public: true,
        });
        yield* fire(readDue);
        const open = yield* Effect.flip(
          call(follow, { address, public: true })
        );
        const { feeds } = yield* call(listFeeds, { unfollowed: true });
        const listed = feeds.find((feed) => feed.address === address);
        // Nobody follows it, so reading it by hand gives its episodes beside the other.
        const read = yield* call(refresh, { id: listed?.id ?? "" });
        return { kept, listed, open, read, secret };
      })
    )
  );
  assert.deepEqual(
    [seen.secret._tag, seen.open._tag],
    ["AlreadyFollowed", "AlreadyFollowed"]
  );
  assert.ok(vault.has(`podcasts.feed.${seen.kept.id}`));
  assert.equal(seen.listed?.problem?.reason, "same_show");
  assert.deepEqual(
    [seen.read.feed.episodes, seen.read.feed.problem, seen.read.feed.followed],
    [1, undefined, false]
  );
});

test("an app's exported list is followed, private feeds among it as private", async () => {
  const host = await podcastHost();
  const { database, run, vault } = podcasts();
  host.pages.set("/open.xml", { body: rss([{ guid: "one" }]) });
  host.pages.set(`/rss/${KEY}`, { body: paid(["one"]) });
  const opml = `<opml version="2.0"><head/><body><outline text="Folder">
    <outline type="rss" text="Night Trains" xmlUrl="${host.at("/open.xml")}"/>
    <outline type="rss" text="Members Only" xmlUrl="${host.at(`/rss/${KEY}`)}"/></outline>
    <outline type="rss" text="Broken" xmlUrl="not an address"/></body></opml>`;
  const { counts, feeds } = Result.getOrThrow(
    await run(
      Effect.gen(function* asked() {
        const first = yield* call(importFeeds, { opml });
        const again = yield* call(importFeeds, { opml });
        yield* fire(readDue);
        return { counts: [first, again], ...(yield* call(listFeeds, {})) };
      })
    )
  );
  assert.deepEqual(counts, [
    { added: 2, already: 0, stopped: 0, unusable: 1 },
    { added: 0, already: 2, stopped: 0, unusable: 1 },
  ]);
  assert.deepEqual(
    feeds
      .toSorted((a, b) => a.title.localeCompare(b.title))
      .map(({ episodes, private: isPrivate, title }) => [
        title,
        isPrivate,
        episodes,
      ]),
    [
      ["Members Only", true, 1],
      ["Night Trains", true, 1],
    ]
  );
  // Two addresses, and the key of the marks.
  assert.equal(vault.size, 3);
  assertNoKey(written(database), "the database");
});

test("the sign-in stays with the host it was given for, also after that host moved the feed for good", async () => {
  const host = await podcastHost();
  const other = await podcastHost();
  const { database, run } = podcasts();
  host.pages.set("/feed.xml", {
    headers: { location: other.at("/feed.xml") },
    status: 301,
  });
  other.pages.set("/feed.xml", { body: paid(["one"]) });
  await run(
    call(add, {
      address: host.at("/feed.xml"),
      password: PASSWORD,
      username: "l",
    })
  );
  for (const guids of [
    ["one", "two"],
    ["one", "two", "three"],
  ]) {
    other.pages.set("/feed.xml", { body: paid(guids) });
    database.exec("UPDATE podcasts_feeds SET next_ms = 0");
    // oxlint-disable-next-line no-await-in-loop -- one read after the other is what is tested
    await run(fire(readDue));
  }
  assert.equal(other.asked.length, 3);
  assert.deepEqual(
    other.asked.filter(({ headers }) => headers.authorization !== undefined),
    []
  );
});

test("a key is kept nowhere, whatever field or spelling a feed, a host or a list puts it in", async () => {
  const host = await podcastHost();
  const { database, events, run } = podcasts();
  const path = `/private/${KEY}.xml`;
  const long = `${"word ".repeat(1597)}see ${KEY}`;
  const wall = `${"x".repeat(7990)}${KEY}`;
  host.pages.set(path, {
    body: rss(
      [
        {
          extra: `<description>Key ${KEY}, shows.example.com/rss?token=${FILE_KEY} or ${KEY}.xml</description>
            <itunes:episodeType>${KEY}</itunes:episodeType>
            <podcast:transcript url="https://cdn.example.com/t" type="${KEY}" language="${KEY}"/>`,
          guid: "one",
        },
        { extra: `<description>${long}</description>`, guid: "two" },
        { extra: `<description>${wall}</description>`, guid: "three" },
      ],
      {
        channel: `<language>${KEY}</language><podcast:medium>${KEY}</podcast:medium><itunes:author>By ${KEY}</itunes:author>`,
      }
    ),
    headers: { etag: `"${KEY}"`, "last-modified": KEY },
  });
  // A public address that turns into one with a key, for good.
  host.pages.set("/show.xml", {
    headers: { location: `/show?auth=${FILE_KEY}` },
    status: 301,
  });
  host.pages.set(`/show?auth=${FILE_KEY}`, { body: rss([{ guid: "x" }]) });
  const address = host.at(`/rss/${KEY}`);
  const { feeds } = Result.getOrThrow(
    await run(
      Effect.gen(function* asked() {
        yield* call(add, { address: host.at(path) });
        yield* call(add, { address: host.at("/show.xml"), public: true });
        yield* call(importFeeds, {
          opml: `<opml version="2.0"><body><outline text="${address}" xmlUrl="${address}"/></body></opml>`,
        });
        yield* fire(readDue);
        return yield* call(listFeeds, {});
      })
    )
  );
  assertNoKey(JSON.stringify(feeds), "an answer");
  assertNoKey(written(database), "the database");
  assertNoKey(eventText(events), "a wide event");
  // The first half of a key cut in two would be as good as most of it.
  assert.equal(written(database).includes(KEY.slice(0, 8)), false);
});

test("a typed address is private unless the person says it is not", async () => {
  const host = await podcastHost();
  const { run } = podcasts();
  for (const path of ["/a.xml", "/b.xml"]) {
    host.pages.set(path, { body: rss([{ guid: path }]) });
  }
  const said = Result.getOrThrow(
    await run(
      Effect.all([
        call(add, { address: host.at("/a.xml") }),
        call(add, { address: host.at("/b.xml"), public: true }),
      ])
    )
  );
  assert.deepEqual(
    said.map(({ private: isPrivate }) => isPrivate),
    [true, false]
  );
});

test("what looks like an address is not sent to Apple as a podcast's name", () => {
  for (const address of [
    `https://shows.example.com/rss/${KEY}`,
    `feed:shows.example.com/${KEY}`,
    `www.example.com/${KEY}`,
    `shows.example.com/rss/${KEY}`,
    `shows.example.com?auth=${KEY}`,
    `https%3A%2F%2Fshows.example.com%2F${KEY}`,
    `127.0.0.1:8080/feed/${KEY}`,
    `localhost:8080/feed/${KEY}`,
    `bücher.example/${KEY}`,
    `हिन्दी.example/${KEY}`,
    `shows.example.com%2Frss%2F${KEY}`,
    `https%253A%252F%252Fshows.example.com%252F${KEY}`,
    `shows.example.com?${KEY}`,
    `ada:${KEY}@shows.example.com`,
    `ada:my%20${KEY}@shows.example.com`,
    `[::1]:8080/feed/${KEY}`,
  ]) {
    assert.equal(looksLikeAddress(address), true, address);
  }
  for (const name of [
    "AC/DC, live",
    "Podcast: The Ride",
    "Feed: the show",
    "R.E.M./U2",
    // How the page says to write a name that was taken for an address.
    "Node. js/React",
    "100% Wild: Bear @ Home",
    "[Untitled]",
    "Why? Because",
    "Mr. Smith & Co.",
    "3.14: a show",
    "24/7",
  ]) {
    assert.equal(looksLikeAddress(name), false, name);
  }
});

test("a search for an address asks no other worker", async () => {
  const asked: string[] = [];
  const failure = await Effect.runPromise(
    Effect.flip(
      call(search, { query: `https://shows.example.com/${KEY}` })
    ).pipe(
      Effect.provide(
        serving(searchLive).pipe(
          Layer.provideMerge(
            testLayer({
              intercept: ({ functionId }, proceed) => {
                asked.push(functionId);
                return proceed;
              },
              name: "podcasts",
            })
          )
        )
      )
    )
  );
  assert.equal(
    failure._tag === "DirectoryUnavailable" && failure.reason,
    "not_a_name"
  );
  assertNoKey(failure.message, "the refusal");
  assert.equal(asked.includes("web::fetch"), false);
});

test("the page's own functions take no other caller", () => {
  assert.deepEqual(
    [add, importFeeds, move, openFeed, remove].map(({ callers }) => callers),
    ["app", "app", "app", "app", "app"]
  );
});

test("nobody can observe a function that takes a typed address", () => {
  assert.deepEqual(
    [add, importFeeds, move].map(({ observable }) => observable),
    [false, false, false]
  );
});

const holds = (address: string) => holdsKey(new URL(address));

test("which addresses plainly hold a key", () => {
  for (const address of [
    `https://www.patreon.com/rss/show?auth=${KEY}`,
    `https://listener:${PASSWORD}@shows.example.com/feed`,
    "https://shows.example.com/private/feed.xml",
    "https://shows.example.com/feed.xml?accessToken=1",
  ]) {
    assert.equal(holds(address), true, address);
  }
  for (const address of [
    "https://shows.example.com/feed.xml?author=ada&keyword=trains",
    "https://feeds.example.com/54321/feed.xml",
  ]) {
    assert.equal(holds(address), false, address);
  }
});

const cleaned = (address: string, text: string) =>
  plain(text, 500, keysOf([{ url: address }]));

test("a key is taken out in every spelling, and ordinary words stay", () => {
  const cases = [
    ["https://a.example.com/rss/kJhGfDsAqW", "Yours: kJhGfDsAqW", "Yours: …"],
    ["https://a.example.com/rss/8374615283", "Yours: 8374615283", "Yours: …"],
    [
      "https://a.example.com/f?auth=ab+cd/12345==",
      "ab+cd/12345== or ab%2Bcd%2F12345%3D%3D",
      "… or …",
    ],
    ["https://a.example.com/f?ab12cd34", "Key AB12CD34", "Key …"],
  ] as const;
  for (const [address, text, expected] of cases) {
    assert.equal(cleaned(address, text), expected, address);
  }
  assert.equal(
    cleaned(
      "https://a.example.com/f?feed=podcast",
      "Welcome to the podcast about podcasts"
    ),
    "Welcome to the podcast about podcasts"
  );
  assert.equal(
    cleaned(
      "https://a.example.com/f",
      `overcast://add?url=x%3Dab%2Bcd https://cdn.example.com/a?n=o'b&token=${FILE_KEY} end`
    ),
    "a link cdn.example.com end"
  );
});

test("a show's name and other words in its address are not taken for its key", () => {
  const cases = [
    [
      `https://www.patreon.com/rss/conspirituality?auth=${KEY}`,
      "conspirituality",
    ],
    ["https://feeds.example.com/freakonomics", "Freakonomics Radio"],
    [`https://a.example.com/shows/conspirituality/${KEY}`, "conspirituality"],
    ["https://a.example.com/f?premium=true", "A true story, construed"],
    ["https://a.example.com/f?post_type=podcast", "A podcast"],
    ["https://a.example.com/über/feed", "Alles darüber"],
    ["https://a.example.com/RadioLab", "Radiolab"],
    ["https://a.example.com/WIRED", "hardwired"],
    [
      "https://a.example.com/f",
      "3Blue1Brown on iPhone15 #TheBestShowInTheWorldEver, 2026-12-24, S01E01-E08",
    ],
    ["https://a.example.com/f", "2026年12月24日に配信した第3回では東京の話"],
    ["https://a.example.com/f", "Node.js/React with Mr.Smith/Jones"],
    ["https://a.example.com/international-news/feed.xml", "international law"],
    [`https://a.example.com/f?token=live_${KEY}`, "live from the station"],
  ] as const;
  for (const [address, text] of cases) {
    assert.equal(cleaned(address, text), text, address);
  }
  // A key of letters alone goes as it is written, and not from inside another word.
  assert.equal(
    cleaned("https://a.example.com/f?auth=trains", "trains, constrains"),
    "…, constrains"
  );
  for (const part of [
    "hgfdsaqwertz",
    "hgfdsaqwertz.xml",
    "feed;token=hgfdsaqwertz",
  ]) {
    assert.equal(
      cleaned(`https://a.example.com/rss/${part}`, "Yours: hgfdsaqwertz."),
      "Yours: ….",
      part
    );
  }
});

test("a key is found beside the words it is joined to, and in what no address here has", () => {
  for (const path of [
    `feeds/show-${KEY}.xml`,
    `show_${KEY}`,
    `feed;token=${KEY}`,
    `f?auth=1234-${KEY}`,
    `f?auth=jane:${KEY}`,
    // None of it is in the address: an earlier one's, or another service's.
    "f",
  ]) {
    assert.equal(
      cleaned(`https://a.example.com/${path}`, `Yours: ${KEY}!`),
      "Yours: …!",
      path
    );
  }
  assert.equal(
    cleaned(
      "https://a.example.com/f",
      "(https://cdn.example.com/Episode(1).mp3?token=trains),then [Book](https://a.example.com/b)[Shop](www.example.com/a) https://a.example.com/c]b?token=trains."
    ),
    "(cdn.example.com),then [Book](a.example.com)[Shop](www.example.com) a.example.com]b"
  );
});

test("the words right after an address stay in scripts written without spaces", () => {
  const cases = [
    [
      "公式サイトhttps://example.com/a?token=trainsをご覧ください。次回は東京の話です。",
      "公式サイトexample.comをご覧ください。次回は東京の話です。",
    ],
    [
      "官网（https://example.com/a）下期我们聊东京。",
      "官网（example.com）下期我们聊东京。",
    ],
    [
      "공식 사이트 www.example.com/a에서 만나요.",
      "공식 사이트 www.example.com에서 만나요.",
    ],
  ] as const;
  for (const [text, expected] of cases) {
    assert.equal(cleaned("https://a.example.com/f", text), expected);
  }
});

test("a site is shown under the name it registered, however long, and without a key beside it", () => {
  assert.deepEqual(
    [
      "https://feeds.thisamericanexample.org/f",
      "https://feeds.thisamericanexample.co.uk/f",
      "https://feeds.thisamericanexample.me.uk/f",
      `https://${KEY}.example.com/f`,
    ].map(siteOf),
    [
      "feeds.thisamericanexample.org",
      "feeds.thisamericanexample.co.uk",
      "feeds.thisamericanexample.me.uk",
      "example.com",
    ]
  );
});

test("an address that plainly holds a key stays private whatever is said of it", async () => {
  const host = await podcastHost();
  const { database, run } = podcasts();
  host.pages.set("/show.xml", { body: rss([{ guid: "one" }]) });
  for (const path of [`/feed?auth=${KEY}`, `/private/x?auth=${NEW_KEY}`]) {
    host.pages.set(path, { body: rss([{ guid: "one" }]) });
  }
  const answers = Result.getOrThrow(
    await run(
      Effect.gen(function* asked() {
        const added = yield* call(add, {
          address: host.at(`/feed?auth=${KEY}`),
          public: true,
        });
        const { id } = yield* call(add, {
          address: host.at("/show.xml"),
          public: true,
        });
        const moved = yield* call(move, {
          address: host.at(`/private/x?auth=${NEW_KEY}`),
          id,
          public: true,
        });
        return [added, moved];
      })
    )
  );
  assert.deepEqual(
    answers.map(({ private: isPrivate }) => isPrivate),
    [true, true]
  );
  assertNoKey(JSON.stringify(answers), "an answer");
  assertNoKey(written(database), "the database");
});

const sayingBoth = (guids: readonly string[]) =>
  rss(
    guids.map((guid) => ({
      extra: `<description>Yours: ${NEW_KEY}, once ${KEY}</description>`,
      guid,
    }))
  );

/** Whether the feed is read from where its host sent it, once its notes were seen to hold no key. */
const readThrough = async (status: number) => {
  const host = await podcastHost();
  const { database, run, vault } = podcasts();
  host.pages.set(`/rss/${KEY}`, {
    headers: { location: `/rss/${NEW_KEY}` },
    status,
  });
  const { episodes } = Result.getOrThrow(
    await run(
      Effect.gen(function* asked() {
        host.pages.set(`/rss/${NEW_KEY}`, { body: sayingBoth(["one"]) });
        yield* call(add, { address: host.at(`/rss/${KEY}`) });
        for (const guids of [
          ["one"],
          ["one", "two"],
          ["one", "two", "three"],
        ]) {
          host.pages.set(`/rss/${NEW_KEY}`, { body: sayingBoth(guids) });
          database.exec("UPDATE podcasts_feeds SET next_ms = 0");
          yield* fire(readDue);
        }
        return yield* call(listEpisodes, {});
      })
    )
  );
  assert.equal(episodes.length, 3);
  assertNoKey(written(database), `the database after a ${status}`);
  return [...vault.values()].join("").includes(NEW_KEY);
};

test("the key of an address a feed redirects to, or was read from before, is taken out too", async () => {
  // Only a redirect for good is where the feed is read from now on.
  assert.deepEqual(await Promise.all([301, 302].map(readThrough)), [
    true,
    false,
  ]);
});

/** A free show whose host can send whoever asks on to an address with a key. */
const sentOn = async () => {
  const host = await podcastHost();
  const worker = podcasts();
  host.pages.set("/free.xml", { body: rss([{ guid: "one" }]) });
  host.pages.set(`/rss?auth=${KEY}`, { body: paid(["one"]) });
  const sendOn = () => {
    host.pages.set("/free.xml", {
      headers: { location: `/rss?auth=${KEY}` },
      status: 302,
    });
  };
  host.pages.set("/other.xml", { body: rss([{ guid: "one" }]) });
  return {
    address: host.at("/free.xml"),
    at: host.at,
    pages: host.pages,
    sendOn,
    ...worker,
  };
};

test("a feed its host sends on to an address with a key is private, whatever is said of it", async () => {
  const added = await sentOn();
  added.sendOn();
  const first = Result.getOrThrow(
    await added.run(call(add, { address: added.address, public: true }))
  );
  const refused = Result.getOrThrow(
    await added.run(Effect.flip(call(openFeed, { id: first.id })))
  );
  assert.deepEqual([first.private, refused._tag], [true, "PrivateAddress"]);
  assertNoKey(written(added.database), "the database");

  // Moved to it, or called free, it is judged the same.
  const moved = await sentOn();
  moved.sendOn();
  const feed = Result.getOrThrow(
    await moved.run(
      Effect.gen(function* asked() {
        const { id } = yield* call(add, {
          address: moved.at("/other.xml"),
          public: true,
        });
        return yield* call(move, {
          address: moved.address,
          id,
          public: true,
        });
      })
    )
  );
  assert.equal(feed.private, true);
  assertNoKey(written(moved.database), "the database");
});

test("a feed of a list called free is judged at its first read, and private when it leads to a key", async () => {
  const { address, database, events, run, sendOn, vault } = await sentOn();
  sendOn();
  const { feeds, episodes } = Result.getOrThrow(
    await run(
      Effect.gen(function* asked() {
        yield* call(importFeeds, {
          opml: `<opml version="2.0"><body><outline text="Paid" xmlUrl="${address}"/></body></opml>`,
          public: true,
        });
        yield* fire(readDue);
        return {
          ...(yield* call(listEpisodes, {})),
          ...(yield* call(listFeeds, {})),
        };
      })
    )
  );
  assert.deepEqual(
    [feeds[0]?.private, feeds[0]?.problem, episodes.length],
    [true, undefined, 1]
  );
  assertNoKey(JSON.stringify([feeds, episodes]), "an answer");
  assertNoKey(written(database), "the database");
  assertNoKey(eventText(events), "a wide event");
  assert.equal(vault.has(`podcasts.feed.${feeds[0]?.id}`), true);
});

test("a free feed stays free, links and all, whatever its host redirects to for a while", async () => {
  const { address, at, database, pages, run } = await sentOn();
  const signed = "/feed?X-Amz-Expires=60&X-Amz-Signature=0a1b2c3d4e5f6a7b8c9d";
  pages.set(signed, { body: rss([{ guid: "one" }]) });
  pages.set("/signed.xml", { headers: { location: signed }, status: 302 });
  // A page to say that the site is closed, behind a redirect that looks like a key.
  pages.set("/login?session=abc", { body: "<html>Back soon</html>" });
  const { episode, feeds } = Result.getOrThrow(
    await run(
      Effect.gen(function* asked() {
        yield* call(add, { address: at("/signed.xml"), public: true });
        const { id } = yield* call(add, { address, public: true });
        pages.set("/free.xml", {
          headers: { location: "/login?session=abc" },
          status: 302,
        });
        database.exec("UPDATE podcasts_feeds SET next_ms = 0");
        yield* fire(readDue);
        const { episodes } = yield* call(listEpisodes, { feed_id: id });
        return {
          episode: yield* call(getEpisode, { id: episodes[0]?.id ?? "" }),
          ...(yield* call(listFeeds, {})),
        };
      })
    )
  );
  assert.deepEqual(
    feeds.map(({ private: isPrivate }) => isPrivate),
    [false, false]
  );
  assert.equal(episode.media[0]?.url, "https://cdn.example.com/one.mp3");
});

test("an episode is the same one however often its feed turns private and public again", async () => {
  const host = await podcastHost();
  const { database, run, store } = podcasts();
  const address = host.at("/feed.xml");
  const both = rss([{ guid: "kept" }, { guid: "gone" }]).replaceAll(
    /<pubDate>.*?<\/pubDate>/gu,
    ""
  );
  host.pages.set("/feed.xml", { body: both });
  const { cursor } = await store(newSince(undefined));
  const ids = Result.getOrThrow(
    await run(
      Effect.gen(function* asked() {
        const { id } = yield* call(add, { address });
        const before = yield* call(listEpisodes, {});
        host.pages.set("/feed.xml", { body: rss([{ guid: "kept" }]) });
        yield* call(openFeed, { id });
        yield* call(move, { address, id });
        host.pages.set("/feed.xml", {
          body: both.replace("<title>gone</title>", "<title>Again</title>"),
        });
        database.exec("UPDATE podcasts_feeds SET next_ms = 0");
        yield* fire(readDue);
        const after = yield* call(listEpisodes, {});
        return [before, after].map(({ episodes }) =>
          episodes.map((each) => each.id).toSorted()
        );
      })
    )
  );
  assert.deepEqual(ids[1], ids[0]);
  const { changes } = await store(newSince(cursor));
  assert.deepEqual(changes, []);
});

test("a followed feed's own secret cannot be named, so following it loses no address", async () => {
  const host = await podcastHost();
  const { run, vault } = podcasts();
  host.pages.set(`/rss/${KEY}`, { body: paid(["one"]) });
  const { again, refused, secret } = Result.getOrThrow(
    await run(
      Effect.gen(function* asked() {
        const { id } = yield* call(add, { address: host.at(`/rss/${KEY}`) });
        yield* call(unfollow, { id });
        const name = `podcasts.feed.${id}`;
        const named = yield* Effect.forEach(
          [name, `secret://${name}`],
          (each) => Effect.exit(call(follow, { secret: each }))
        );
        return {
          again: yield* call(resume, { id }),
          refused: named.map(({ _tag }) => _tag),
          secret: name,
        };
      })
    )
  );
  assert.deepEqual(refused, ["Failure", "Failure"]);
  assert.deepEqual([again.followed, again.problem], [true, undefined]);
  assert.equal(vault.get(secret)?.includes(KEY), true);
});

test("a feed followed again still knows the keys and passwords it had", async () => {
  const host = await podcastHost();
  const { database, run } = podcasts();
  const address = host.at("/rss/second");
  const serve = (guids: readonly string[]) => {
    const extra = "<description>Once trainspotting, hgfdsaqwertz</description>";
    const body = rss(guids.map((guid) => ({ extra, guid })));
    host.pages.set("/rss/hgfdsaqwertz", { body });
    host.pages.set("/rss/second", { body });
  };
  serve(["one"]);
  Result.getOrThrow(
    await run(
      Effect.gen(function* asked() {
        const { id } = yield* call(add, {
          address: host.at("/rss/hgfdsaqwertz"),
          password: "trainspotting",
          username: "ada",
        });
        yield* call(move, { address, id });
        yield* call(unfollow, { id });
        yield* call(add, { address });
        serve(["one", "two"]);
        database.exec("UPDATE podcasts_feeds SET next_ms = 0");
        yield* fire(readDue);
      })
    )
  );
  const kept = written(database);
  assert.equal(kept.includes('"title":"two"'), true);
  assert.deepEqual(
    ["trainspotting", "hgfdsaqwertz"].filter((key) => kept.includes(key)),
    []
  );
});

test("a feed wrongly called free loses its key everywhere once it is private", async () => {
  const host = await podcastHost();
  const { database, run } = podcasts();
  const saying = (guid: string) => ({
    extra: `<description>Yours: ${KEY}</description>`,
    guid,
    title: `${guid} for ${KEY}`,
  });
  const options = { channel: `<podcast:guid>${SHOW}</podcast:guid>` };
  const address = host.at(`/rss/${KEY}`);
  host.pages.set(`/rss/${KEY}`, {
    body: rss([saying("old"), saying("new")], options),
  });
  const { id } = Result.getOrThrow(
    await run(call(add, { address, public: true }))
  );
  host.pages.set(`/rss/${KEY}`, { body: rss([saying("new")], options) });
  const feed = Result.getOrThrow(await run(call(move, { address, id })));
  assert.deepEqual([feed.private, feed.episodes], [true, 2]);
  assertNoKey(written(database), "the database");
  // Nor is it known any more by marks a guess can be checked against.
  const guess = createHash("sha256").update('["old"]').digest("hex");
  assert.equal(written(database).includes(guess), false);
});

test("a feed of thousands of episodes becomes private well within a transaction's time", async () => {
  const host = await podcastHost();
  const { database, run } = podcasts(
    { largest_feed_megabytes: 5 },
    { slowDatabase: true }
  );
  const guids = Array.from({ length: 4000 }, (_, at) => `g${at}`);
  host.pages.set("/feed.xml", {
    body: rss(
      guids.map((guid) => ({
        extra: `<description>Yours: ${KEY}</description>`,
        guid,
      }))
    ),
  });
  const address = host.at("/feed.xml");
  const { id } = Result.getOrThrow(
    await run(call(add, { address, public: true }))
  );
  host.pages.set("/feed.xml", { body: rss([{ guid: "g0" }]) });
  const start = performance.now();
  const feed = Result.getOrThrow(await run(call(move, { address, id })));
  assert.ok(performance.now() - start < 10_000);
  assert.deepEqual([feed.private, feed.episodes], [true, 4000]);
  assertNoKey(written(database), "the database");
});

test("a guess of a private feed's key cannot be checked against what is kept of its text", async () => {
  const host = await podcastHost();
  const { database, run } = podcasts();
  const body = paid(["one"]);
  host.pages.set(`/rss/${KEY}`, { body });
  await run(call(add, { address: host.at(`/rss/${KEY}`) }));
  const plainDigest = createHash("sha256")
    .update(JSON.stringify([body]))
    .digest("hex");
  assert.equal(written(database).includes(plainDigest), false);
});

test("a feed is private until the person says it is free, and then shows its links", async () => {
  const host = await podcastHost();
  const { run, vault } = podcasts();
  host.pages.set("/feed.xml", { body: rss([{ guid: "one" }]) });
  const opened = Result.getOrThrow(
    await run(
      Effect.gen(function* asked() {
        const before = yield* call(add, { address: host.at("/feed.xml") });
        const after = yield* call(openFeed, { id: before.id });
        const { episodes } = yield* call(listEpisodes, {});
        const [first] = episodes;
        return {
          after,
          before,
          episode: yield* call(getEpisode, { id: first?.id ?? "" }),
          kept: episodes.length,
        };
      })
    )
  );
  assert.deepEqual(
    [opened.before.private, opened.after.private, opened.kept],
    [true, false, 1]
  );
  assert.equal(opened.after.address, host.at("/feed.xml"));
  assert.equal(opened.episode.media[0]?.url, "https://cdn.example.com/one.mp3");
  assert.equal(
    [...vault.keys()].some((name) => name.includes("feed.")),
    false
  );
  // One whose address plainly holds a key stays as it is.
  host.pages.set(`/feed?auth=${KEY}`, { body: rss([{ guid: "x" }]) });
  const refused = Result.getOrThrow(
    await run(
      Effect.gen(function* asked() {
        const feed = yield* call(add, {
          address: host.at(`/feed?auth=${KEY}`),
        });
        return yield* Effect.flip(call(openFeed, { id: feed.id }));
      })
    )
  );
  assert.equal(refused._tag, "PrivateAddress");
});

test("a public feed that turns private takes its old links with it, unlisted episodes included", async () => {
  const host = await podcastHost();
  const { run } = podcasts();
  host.pages.set("/feed.xml", {
    body: rss([
      { at: day(1), guid: "old" },
      { at: day(2), guid: "new" },
    ]),
  });
  host.pages.set(`/rss/${KEY}`, { body: rss([{ at: day(2), guid: "new" }]) });
  const urls = Result.getOrThrow(
    await run(
      Effect.gen(function* asked() {
        const { id } = yield* call(follow, {
          address: host.at("/feed.xml"),
          public: true,
        });
        yield* call(move, { address: host.at(`/rss/${KEY}`), id });
        const { episodes } = yield* call(listEpisodes, {});
        return yield* Effect.all(
          episodes.map((each) => call(getEpisode, { id: each.id }))
        );
      })
    )
  );
  assert.equal(urls.length, 2);
  assert.equal(JSON.stringify(urls).includes("https://"), false);
});
