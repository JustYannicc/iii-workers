// Following and reading public feeds: what is kept, what stays the same thing when a feed changes
// around it, and what happens when a host does not answer.
import assert from "node:assert/strict";

import { Effect, Result } from "effect";
import { call } from "iii-effect";
import { fire } from "iii-effect-adapters/testing/schedule";
import { test } from "vitest";

import {
  episodeItem,
  follow,
  getEpisode,
  getFeed,
  importFeeds,
  listEpisodes,
  listFeeds,
  refresh,
  remove,
  resume,
  subscriptions,
  unfollow,
} from "../src/contracts.ts";
import { readDue } from "../src/feeds.ts";
import { day, podcastHost, podcasts, rss } from "./harness.ts";

/** Lets the next read ask the host again: a feed just read is otherwise left alone. */
const due = "UPDATE podcasts_feeds SET next_ms = 0";

test("a followed feed's episodes are kept, newest first, with what the feed says of each", async () => {
  const host = await podcastHost();
  const { run } = podcasts();
  host.pages.set("/feed.xml", {
    body: rss([
      { at: day(1), guid: "one" },
      {
        at: day(3),
        extra: `<itunes:duration>1:02:03</itunes:duration><itunes:season>2</itunes:season><itunes:episode>7</itunes:episode>
          <description>&lt;p&gt;Snow.&lt;/p&gt;</description>
          <podcast:chapters url="https://cdn.example.com/two.json" type="application/json+chapters"/>
          <podcast:transcript url="https://cdn.example.com/two.vtt" type="text/vtt" language="en"/>
          <podcast:alternateEnclosure type="video/mp4" height="720"><podcast:source uri="https://cdn.example.com/two.mp4"/></podcast:alternateEnclosure>`,
        guid: "two",
      },
      {
        at: day(2),
        guid: "words only",
        audio: "https://cdn.example.com/a.txt",
      },
    ]).replace(
      'a.txt" length="1000" type="audio/mpeg"',
      'a.txt" type="text/plain"'
    ),
  });
  const result = Result.getOrThrow(
    await run(
      Effect.gen(function* result() {
        const feed = yield* call(follow, {
          address: host.at("/feed.xml"),
          public: true,
        });
        const { episodes } = yield* call(listEpisodes, { feed_id: feed.id });
        const first = yield* call(getEpisode, { id: episodes[0]?.id ?? "" });
        return { episodes, feed, first };
      })
    )
  );
  assert.equal(result.feed.title, "Night Trains");
  assert.equal(result.feed.description, "About trains");
  assert.equal(result.feed.private, false);
  assert.equal(result.feed.address, host.at("/feed.xml"));
  assert.deepEqual(
    result.episodes.map(({ title }) => title),
    ["two", "one"]
  );
  assert.equal(result.first.duration_seconds, 3723);
  assert.equal(result.first.season, 2);
  assert.equal(result.first.number, 7);
  assert.equal(result.first.summary, "Snow.");
  assert.deepEqual(
    result.first.media.map(({ height, kind, url }) => ({ height, kind, url })),
    [
      {
        height: undefined,
        kind: "audio",
        url: "https://cdn.example.com/two.mp3",
      },
      { height: 720, kind: "video", url: "https://cdn.example.com/two.mp4" },
    ]
  );
  assert.equal(result.first.chapters?.url, "https://cdn.example.com/two.json");
  assert.equal(result.first.transcripts[0]?.language, "en");
});

test("the same feed under another spelling, its own address or its show's id is not followed twice", async () => {
  const host = await podcastHost();
  const { run } = podcasts();
  const guid =
    "<podcast:guid>917393e3-1b1e-5cef-ace4-edaa54e1f810</podcast:guid>";
  const body = rss([{ guid: "one" }], { channel: guid });
  host.pages.set("/feed.xml", { body });
  host.pages.set("/copy.xml", { body });
  await run(call(follow, { address: host.at("/feed.xml"), public: true }));
  const spellings = [
    host.at("/feed.xml/"),
    host.at("/feed.xml").replace("http://", "feed:http://"),
    host.at("/copy.xml"),
  ];
  const again = await run(
    Effect.all(
      spellings.map((address) =>
        Effect.flip(call(follow, { address, public: true }))
      )
    )
  );
  assert.deepEqual(
    Result.getOrThrow(again).map(({ _tag }) => _tag),
    ["AlreadyFollowed", "AlreadyFollowed", "AlreadyFollowed"]
  );
});

test("a feed read once has its episodes and is not followed, until somebody follows it", async () => {
  const host = await podcastHost();
  const { database, run } = podcasts();
  const address = host.at("/feed.xml");
  const publish = (...guids: string[]) => {
    host.pages.set("/feed.xml", {
      body: rss(guids.map((guid, n) => ({ at: day(n + 1), guid }))),
    });
  };
  publish("one");
  const seen = Result.getOrThrow(
    await run(
      Effect.gen(function* looking() {
        const once = yield* call(follow, { address, once: true, public: true });
        const { episodes } = yield* call(listEpisodes, { feed_id: once.id });
        const { item } = yield* call(episodeItem, {
          id: episodes[0]?.id ?? "",
        });
        publish("one", "two");
        // Its turn never comes, and it is nobody's subscription.
        database.exec(due);
        yield* fire(readDue);
        const { episodes: later } = yield* call(getFeed, { id: once.id });
        const { subscriptions: shows } = yield* call(subscriptions, {});
        const { feeds } = yield* call(listFeeds, {});
        // Asked at once again it is left alone, and after a while it is read anew.
        const soon = yield* call(follow, { address, once: true, public: true });
        database.exec("UPDATE podcasts_feeds SET checked_ms = 1");
        const again = yield* call(follow, {
          address,
          once: true,
          public: true,
        });
        const followed = yield* call(follow, { address, public: true });
        const refused = yield* Effect.flip(
          call(follow, { address, once: true, public: true })
        );
        return {
          again,
          feeds,
          followed,
          item,
          later,
          once,
          refused,
          shows,
          soon,
        };
      })
    )
  );
  assert.deepEqual([seen.once.followed, seen.once.episodes], [false, 1]);
  assert.deepEqual([seen.later, seen.shows, seen.feeds], [1, [], []]);
  assert.deepEqual([seen.soon.episodes, seen.again.episodes], [1, 2]);
  assert.equal(seen.again.followed, false);
  assert.deepEqual(
    [seen.followed.id, seen.followed.followed],
    [seen.once.id, true]
  );
  assert.equal(seen.refused._tag, "AlreadyFollowed");
  assert.deepEqual(
    [seen.item.service, seen.item.kind, seen.item.title, seen.item.show?.title],
    ["podcasts", "episode", "one", "Night Trains"]
  );
});

test("a feed read once may look like a followed show, and says when it cannot be read", async () => {
  const host = await podcastHost();
  const { run } = podcasts();
  const body = rss([{ guid: "one" }], {
    channel:
      "<podcast:guid>917393e3-1b1e-5cef-ace4-edaa54e1f810</podcast:guid>",
  });
  host.pages.set("/feed.xml", { body });
  host.pages.set("/copy.xml", { body });
  const seen = Result.getOrThrow(
    await run(
      Effect.gen(function* looking() {
        yield* call(follow, { address: host.at("/feed.xml"), public: true });
        const copy = { address: host.at("/copy.xml"), public: true };
        const refused = yield* Effect.flip(call(follow, copy));
        const once = yield* call(follow, { ...copy, once: true });
        // Following it for good asks what following it at once would have asked.
        const asks = yield* Effect.flip(call(follow, copy));
        const both = yield* call(follow, { ...copy, anyway: true });
        const missing = yield* Effect.flip(
          call(follow, { ...copy, address: host.at("/none.xml"), once: true })
        );
        return { asks, both, missing, once, refused };
      })
    )
  );
  assert.deepEqual(
    [seen.refused._tag, seen.once.followed, seen.missing._tag],
    ["AlreadyFollowed", false, "FeedRefused"]
  );
  assert.deepEqual(
    [seen.asks._tag, seen.both.followed, seen.both.id],
    ["AlreadyFollowed", true, seen.once.id]
  );
});

test("following a feed counts, also while another call reads it once", async () => {
  const host = await podcastHost();
  // The database answers late, so both have read the feed before either writes it.
  const { run } = podcasts({}, { slowDatabase: true });
  host.pages.set("/feed.xml", { body: rss([{ guid: "one" }]) });
  const address = host.at("/feed.xml");
  const { answers, feeds } = Result.getOrThrow(
    await run(
      Effect.gen(function* both() {
        const answered = yield* Effect.all(
          [
            call(follow, { address, once: true, public: true }),
            call(follow, { address, public: true }),
          ].map((each) => Effect.result(each)),
          { concurrency: 2 }
        );
        return { answers: answered, ...(yield* call(listFeeds, {})) };
      })
    )
  );
  assert.deepEqual(
    feeds.map(({ followed }) => followed),
    [true]
  );
  assert.ok(answers[1] !== undefined && Result.isSuccess(answers[1]));
});

test("an imported list says which of its shows are kept and not followed", async () => {
  const host = await podcastHost();
  const { run } = podcasts();
  host.pages.set("/feed.xml", { body: rss([{ guid: "one" }]) });
  const address = host.at("/feed.xml");
  const counts = Result.getOrThrow(
    await run(
      Effect.andThen(
        call(follow, { address, once: true, public: true }),
        call(importFeeds, {
          opml: `<opml version="2.0"><body><outline text="A" xmlUrl="${address}"/></body></opml>`,
          public: true,
        })
      )
    )
  );
  assert.deepEqual(counts, { added: 0, already: 0, stopped: 1, unusable: 0 });
});

test("a public feed is followed and read without the secrets worker", async () => {
  const host = await podcastHost();
  const { database, run } = podcasts({}, { secrets: false });
  host.pages.set("/feed.xml", { body: rss([{ guid: "one" }]) });
  await run(call(follow, { address: host.at("/feed.xml"), public: true }));
  host.pages.set("/feed.xml", {
    body: rss([{ guid: "one" }, { guid: "two" }]),
  });
  database.exec(due);
  const { feeds } = Result.getOrThrow(
    await run(Effect.andThen(fire(readDue), call(listFeeds, {})))
  );
  assert.deepEqual(
    feeds.map(({ episodes, problem }) => [episodes, problem]),
    [[2, undefined]]
  );
});

test("an episode keeps its id when its title changes, its file moves or its host renames every id", async () => {
  const host = await podcastHost();
  const { database, run } = podcasts();
  host.pages.set("/feed.xml", {
    body: rss([
      { at: day(1), guid: "one" },
      { at: day(2), guid: "two" },
      { at: day(3), guid: "three" },
    ]),
  });
  const before = Result.getOrThrow(
    await run(
      Effect.gen(function* before() {
        const { id } = yield* call(follow, {
          address: host.at("/feed.xml"),
          public: true,
        });
        return { id, ...(yield* call(listEpisodes, {})) };
      })
    )
  );
  database.exec("UPDATE podcasts_feeds SET checked_ms = 1, next_ms = 0");
  host.pages.set("/feed.xml", {
    body: rss([
      // Its title and file changed, its id did not.
      {
        at: day(1),
        audio: "https://new.example.com/1.mp3",
        guid: "one",
        title: "One, again",
      },
      // Its id changed; the recording is the same one, its address newly signed.
      {
        at: day(2),
        audio: "https://cdn.example.com/two.mp3?signed=1",
        guid: "host:2",
        title: "Zwei",
      },
      // Its id and file changed; the title and the time did not.
      {
        at: day(3),
        audio: "https://new.example.com/3.mp3",
        guid: "host:3",
        title: "three",
      },
      { at: day(4), guid: "four" },
    ]),
  });
  const after = Result.getOrThrow(
    await run(
      Effect.gen(function* after() {
        const counts = yield* call(refresh, { id: before.id });
        return { counts, ...(yield* call(listEpisodes, {})) };
      })
    )
  );
  assert.equal(after.counts.new, 1);
  assert.equal(after.counts.changed, 3);
  assert.deepEqual(
    after.episodes.map(({ title }) => title),
    ["four", "three", "Zwei", "One, again"]
  );
  assert.deepEqual(
    after.episodes.slice(1).map(({ id }) => id),
    before.episodes.map(({ id }) => id)
  );
});

test("an episode the feed no longer lists stays and says so", async () => {
  const host = await podcastHost();
  const { database, run } = podcasts();
  host.pages.set("/feed.xml", {
    body: rss([
      { at: day(1), guid: "one" },
      { at: day(2), guid: "two" },
    ]),
  });
  await run(call(follow, { address: host.at("/feed.xml"), public: true }));
  host.pages.set("/feed.xml", { body: rss([{ at: day(2), guid: "two" }]) });
  database.exec(due);
  const listed = Result.getOrThrow(
    await run(
      Effect.gen(function* listed() {
        yield* fire(readDue);
        const { episodes } = yield* call(listEpisodes, {});
        return yield* Effect.all(
          episodes.map(({ id }) =>
            call(getEpisode, { id }).pipe(
              Effect.map(({ listed: still, title }) => [title, still])
            )
          )
        );
      })
    )
  );
  assert.deepEqual(listed, [
    ["two", true],
    ["one", false],
  ]);
});

test("an unchanged feed is not sent again", async () => {
  const host = await podcastHost();
  const { database, run } = podcasts();
  host.pages.set("/feed.xml", {
    body: rss([{ guid: "one" }]),
    headers: { etag: '"v1"' },
  });
  await run(call(follow, { address: host.at("/feed.xml"), public: true }));
  database.exec(due);
  await run(fire(readDue));
  assert.deepEqual(
    host.asked.map(({ headers }) => headers["if-none-match"]),
    [undefined, '"v1"']
  );
  // The same with an address beside it, which is no redirect.
  host.pages.set("/feed.xml", {
    headers: { location: "/feed.xml" },
    status: 304,
  });
  database.exec(due);
  const { feeds } = Result.getOrThrow(
    await run(Effect.andThen(fire(readDue), call(listFeeds, {})))
  );
  assert.equal(feeds[0]?.problem, undefined);
  assert.equal(host.asked.length, 3);
});

test("a host that answers for good from elsewhere moves the feed; one that does so for now does not", async () => {
  const host = await podcastHost();
  const { database, run } = podcasts();
  const body = rss([{ guid: "one" }]);
  host.pages.set("/old.xml", { body });
  host.pages.set("/new.xml", { body });
  await run(call(follow, { address: host.at("/old.xml"), public: true }));
  const readFrom = async (status: number) => {
    host.pages.set("/old.xml", { headers: { location: "/new.xml" }, status });
    database.exec(due);
    const { feeds } = Result.getOrThrow(
      await run(Effect.andThen(fire(readDue), call(listFeeds, {})))
    );
    return feeds.map(({ address }) => address);
  };
  assert.deepEqual(await readFrom(302), [host.at("/old.xml")]);
  // Moved, though nothing in it changed.
  assert.deepEqual(await readFrom(301), [host.at("/new.xml")]);
});

test("a feed that says it moved is followed there only when that is the same show", async () => {
  const host = await podcastHost();
  const { database, run } = podcasts();
  const says = (to: string, more: string) =>
    rss([{ guid: "one" }, { guid: more }], {
      channel: `<itunes:new-feed-url>${host.at(to)}</itunes:new-feed-url>`,
    });
  host.pages.set("/old.xml", { body: rss([{ guid: "one" }]) });
  host.pages.set("/other.xml", { body: rss([{ guid: "another show" }]) });
  host.pages.set("/new.xml", { body: rss([{ guid: "one" }]) });
  await run(call(follow, { address: host.at("/old.xml"), public: true }));
  const readFrom = async () => {
    database.exec(due);
    const { feeds } = Result.getOrThrow(
      await run(Effect.andThen(fire(readDue), call(listFeeds, {})))
    );
    return feeds.map(({ address }) => address);
  };
  host.pages.set("/old.xml", { body: says("/other.xml", "two") });
  assert.deepEqual(await readFrom(), [host.at("/old.xml")]);
  host.pages.set("/old.xml", { body: says("/new.xml", "three") });
  assert.deepEqual(await readFrom(), [host.at("/new.xml")]);
});

test("a feed that cannot be read says why, keeps its episodes, and is tried later each time", async () => {
  const host = await podcastHost();
  const { database, run } = podcasts();
  host.pages.set("/feed.xml", { body: rss([{ guid: "one" }]) });
  const { id } = Result.getOrThrow(
    await run(call(follow, { address: host.at("/feed.xml"), public: true }))
  );
  const answers = [
    { headers: { "retry-after": "7200" }, status: 503 },
    { body: "<html><body>Sign in</body></html>" },
    { body: rss([]) },
    { status: 410 },
  ];
  const tried = Result.getOrThrow(
    await run(
      Effect.all(
        answers.map((answer) =>
          Effect.gen(function* tryOnce() {
            host.pages.set("/feed.xml", answer);
            database.exec(due);
            const now = Date.now();
            yield* fire(readDue);
            const feed = yield* call(getFeed, { id });
            const row = database
              .prepare("SELECT next_ms FROM podcasts_feeds")
              .get();
            return {
              episodes: feed.episodes,
              reason: feed.problem?.reason,
              wait: Math.round((Number(row?.next_ms) - now) / 3_600_000),
            };
          })
        )
      )
    )
  );
  // Asked to wait two hours, then the hour doubled at each failure.
  assert.deepEqual(tried, [
    { episodes: 1, reason: "busy", wait: 2 },
    { episodes: 1, reason: "not_a_feed", wait: 2 },
    { episodes: 1, reason: "nothing_to_play", wait: 4 },
    { episodes: 1, reason: "gone", wait: 8 },
  ]);
  host.pages.set("/feed.xml", { body: rss([{ guid: "one" }]) });
  database.exec(due);
  const well = Result.getOrThrow(
    await run(Effect.andThen(fire(readDue), call(getFeed, { id })))
  );
  assert.equal(well.problem, undefined);
});

test("a feed larger than the setting is not read, and neither is this machine without the host's word", async () => {
  const host = await podcastHost();
  const { run } = podcasts();
  host.pages.set("/large.xml", {
    body: rss([
      {
        extra: `<description>${"x".repeat(1_100_000)}</description>`,
        guid: "one",
      },
    ]),
  });
  const large = Result.getOrThrow(
    await run(
      Effect.flip(
        call(follow, { address: host.at("/large.xml"), public: true })
      )
    )
  );
  assert.equal(large._tag === "FeedRefused" && large.reason, "too_large");
  const guarded = podcasts({}, { allowPrivate: false });
  const refused = Result.getOrThrow(
    await guarded.run(
      Effect.flip(
        call(follow, { address: host.at("/large.xml"), public: true })
      )
    )
  );
  assert.equal(
    refused._tag === "FeedRefused" && refused.reason,
    "blocked_address"
  );
});

test("an unfollowed feed is left alone until it is taken up again; a removed one is gone", async () => {
  const host = await podcastHost();
  const { database, run } = podcasts();
  host.pages.set("/feed.xml", { body: rss([{ guid: "one" }]) });
  const { id } = Result.getOrThrow(
    await run(call(follow, { address: host.at("/feed.xml"), public: true }))
  );
  await run(call(unfollow, { id }));
  database.exec(due);
  await run(fire(readDue));
  assert.equal(host.asked.length, 1);
  await run(Effect.andThen(call(resume, { id }), fire(readDue)));
  assert.equal(host.asked.length, 2);
  // Following it once more is taking it up again, too.
  const again = await run(
    Effect.andThen(
      call(unfollow, { id }),
      call(follow, { address: host.at("/feed.xml"), public: true })
    )
  );
  assert.equal(Result.getOrThrow(again).followed, true);
  const gone = Result.getOrThrow(
    await run(
      Effect.gen(function* gone() {
        yield* call(remove, { id, title: "Night Trains" });
        return {
          episodes: yield* call(listEpisodes, {}),
          feeds: yield* call(listFeeds, { unfollowed: true }),
        };
      })
    )
  );
  assert.deepEqual(gone.feeds.feeds, []);
  assert.deepEqual(gone.episodes.episodes, []);
});

test("a feed removed while its host is asked leaves no episode behind", async () => {
  const host = await podcastHost();
  const { database, run } = podcasts();
  host.pages.set("/feed.xml", { body: rss([{ guid: "one" }]) });
  const { id } = Result.getOrThrow(
    await run(call(follow, { address: host.at("/feed.xml"), public: true }))
  );
  // The host's answer comes only after the feed is gone.
  host.pages.set("/feed.xml", {
    before: () => {
      database.exec(
        "DELETE FROM podcasts_episodes; DELETE FROM podcasts_feeds"
      );
    },
    body: rss([{ guid: "one" }, { guid: "two" }]),
  });
  database.exec("UPDATE podcasts_feeds SET checked_ms = 1");
  const refused = await run(Effect.flip(call(refresh, { id })));
  assert.equal(Result.getOrThrow(refused)._tag, "NoSuchFeed");
  const left = database
    .prepare("SELECT COUNT(*) AS n FROM podcasts_episodes")
    .get();
  assert.equal(left?.n, 0);
});
