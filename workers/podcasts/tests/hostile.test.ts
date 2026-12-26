// What a feed, a host or bad timing can try: none of it freezes the worker, breaks another feed's
// answers, or leaves something half done.
import assert from "node:assert/strict";

import { Effect, Result } from "effect";
import { call } from "iii-effect";
import { fire } from "iii-effect-adapters/testing/schedule";
import { test } from "vitest";

import {
  add,
  follow,
  importFeeds,
  listEpisodes,
  listFeeds,
  move,
  refresh,
  releases,
  remove,
  resume,
  unfollow,
} from "../src/contracts.ts";
import { newSince } from "../src/episodes.ts";
import { readDue } from "../src/feeds.ts";
import { keysOf } from "../src/keys.ts";
import { readFeed } from "../src/read-feed.ts";
import { day, podcastHost, podcasts, rss } from "./harness.ts";
import type { Item } from "./harness.ts";

type Worker = ReturnType<typeof podcasts>;
/** The time this process has worked, which other work on the machine does not lengthen as it does a clock's. */
const workedMs = () => {
  const { system, user } = process.cpuUsage();
  return (system + user) / 1000;
};

const SHOW =
  "<podcast:guid>917393e3-1b1e-5cef-ace4-edaa54e1f810</podcast:guid>";
const KEY = "k3y9f8e7d6c5b4a3f2e1";
const DUE =
  "UPDATE podcasts_feeds SET next_ms = 0, checked_ms = 1 WHERE checked_ms > 0; UPDATE podcasts_feeds SET next_ms = 0";

const readAll = async ({ database, run }: Worker) => {
  database.exec(DUE);
  await run(fire(readDue));
};
/** The titles of the episodes reported while `during` ran. */
const reported = async (worker: Worker, during: () => Promise<void>) => {
  const { cursor } = await worker.store(newSince(undefined));
  await during();
  const { changes } = await worker.store(newSince(cursor));
  return changes.map(({ title }) => title);
};
const feedsOf = async ({ run }: Worker) => {
  const { feeds } = Result.getOrThrow(
    await run(call(listFeeds, { unfollowed: true }))
  );
  return feeds;
};
const count = ({ database }: Worker, table: string) =>
  Number(database.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()?.n);

const text = (summary: string) =>
  readFeed(
    rss([
      {
        extra: `<description><![CDATA[${summary}]]></description>`,
        guid: "a",
      },
    ]),
    "https://shows.example.com/feed"
  ).episodes[0]?.summary ?? "";

test("markup without an end, and text cut inside a character, are read in no time", () => {
  const start = workedMs();
  for (const piece of ["<", "<br ", " \n", "</p"]) {
    text(piece.repeat(200_000));
  }
  assert.ok(workedMs() - start < 2000);
  const cut = text(`${"x".repeat(7999)}😀${"y".repeat(100)}`);
  assert.equal(cut.isWellFormed(), true);
  assert.ok(text("word ".repeat(5000)).endsWith("word"));
});

const parts = (length: number) =>
  `/${Array.from({ length }, (_, at) => `p${at + 1000}x`).join("/")}`;

test("notes that look like the start of an address, and a long list, hold up nothing", async () => {
  const start = workedMs();
  const extra = `<description>${"a-".repeat(16_000)}</description>`;
  const body = rss(
    Array.from({ length: 150 }, (_, at) => ({ extra, guid: `g${at}` }))
  );
  readFeed(body, "https://shows.example.com/feed", keysOf([]));
  assert.ok(workedMs() - start < 2000);

  const { run } = podcasts();
  const began = workedMs();
  const { added } = Result.getOrThrow(
    await run(
      call(importFeeds, {
        opml: `<opml version="2.0"><body>${'<outline text="a"/>'.repeat(200_000)}</body></opml>`,
      })
    )
  );
  assert.equal(added, 0);
  assert.ok(workedMs() - began < 4000);
});

test("an address of thousands of parts holds up nothing", async () => {
  const host = await podcastHost();
  const { run } = podcasts();
  const body = rss(
    Array.from({ length: 500 }, (_, at) => ({
      extra: `<description>${"p1x p2000 notes ".repeat(100)}</description>`,
      guid: `g${at}`,
    }))
  );
  host.pages.set("/feed.xml", {
    headers: { location: parts(2300) },
    status: 301,
  });
  host.pages.set(parts(2300), { body });
  host.pages.set(parts(500), { body });
  const refused = Result.getOrThrow(
    await run(
      Effect.all(
        [host.at("/feed.xml"), host.at(parts(2300))].map((address) =>
          Effect.flip(call(add, { address }))
        )
      )
    )
  );
  assert.deepEqual(
    refused.map((each) => each._tag === "FeedRefused" && each.reason),
    ["address_unusable", "address_unusable"]
  );
  const start = workedMs();
  Result.getOrThrow(await run(call(add, { address: host.at(parts(500)) })));
  assert.ok(workedMs() - start < 3000);
});

test("a number no answer can carry breaks no list", async () => {
  const host = await podcastHost();
  const worker = podcasts();
  host.pages.set("/feed.xml", {
    body: rss([
      {
        extra:
          "<itunes:duration>99999999999999999999</itunes:duration><itunes:season>1e300</itunes:season>",
        guid: "one",
      },
    ]),
  });
  await worker.run(
    call(follow, { address: host.at("/feed.xml"), public: true })
  );
  const listed = Result.getOrThrow(
    await worker.run(
      Effect.gen(function* asked() {
        const { episodes } = yield* call(listEpisodes, {});
        const { items } = yield* call(releases, {
          since: "2026-01-01T00:00:00Z",
        });
        return [episodes.length, items.length, episodes[0]?.duration_seconds];
      })
    )
  );
  assert.deepEqual(listed, [1, 1, undefined]);
});

test("a feed that cannot be kept is tried later each time and says so", async () => {
  const host = await podcastHost();
  const worker = podcasts();
  host.pages.set("/feed.xml", { body: rss([{ guid: "one" }]) });
  await worker.run(
    call(follow, { address: host.at("/feed.xml"), public: true })
  );
  host.pages.set("/feed.xml", {
    body: rss([{ guid: "one" }, { guid: "two" }]),
  });
  worker.database.exec(
    "CREATE TRIGGER full BEFORE INSERT ON podcasts_episodes BEGIN SELECT RAISE(ABORT, 'x'); END"
  );
  await readAll(worker);
  const row = worker.database
    .prepare("SELECT failures, problem, next_ms FROM podcasts_feeds")
    .get();
  assert.equal(row?.failures, 1);
  assert.equal(row?.problem, "not_kept");
  assert.ok(Number(row?.next_ms) > Date.now() + 1_800_000);
});

const news = (n: number): Item => ({
  at: day(n),
  audio: `https://cdn.example.com/play.php?ep=${n}`,
  guid: `g${n}`,
  title: `News ${n}`,
});

test("episodes played by one script are told apart", async () => {
  const host = await podcastHost();
  const worker = podcasts();
  host.pages.set("/feed.xml", { body: rss([news(1), news(2)]) });
  await worker.run(
    call(follow, { address: host.at("/feed.xml"), public: true })
  );
  const titles = await reported(worker, async () => {
    host.pages.set("/feed.xml", { body: rss([news(2), news(3)]) });
    await readAll(worker);
    host.pages.set("/feed.xml", { body: rss([news(3), news(4)]) });
    await readAll(worker);
  });
  assert.deepEqual(titles, ["News 3", "News 4"]);
  assert.equal(count(worker, "podcasts_episodes"), 4);
  // Without ids of their own, the query is what tells them apart.
  const { episodes } = readFeed(
    rss([news(1), news(2), news(3)]).replaceAll(/<guid.*?<\/guid>/gu, ""),
    "https://shows.example.com/feed"
  );
  assert.equal(episodes.length, 3);
});

test("the next episode of a feed that lists only its latest is new, dated or not", async () => {
  const dates = [
    ["", ""],
    [day(3), day(3)],
    [day(3), day(4)],
  ] as const;
  const titles = await Promise.all(
    dates.map(async ([was, is]) => {
      const host = await podcastHost();
      const worker = podcasts();
      host.pages.set("/feed.xml", { body: rss([{ at: was, guid: "a" }]) });
      await worker.run(
        call(follow, { address: host.at("/feed.xml"), public: true })
      );
      return await reported(worker, async () => {
        host.pages.set("/feed.xml", { body: rss([{ at: is, guid: "b" }]) });
        await readAll(worker);
      });
    })
  );
  assert.deepEqual(titles, [["b"], ["b"], ["b"]]);
});

test("a feed that claims another's id does not keep that one from being followed", async () => {
  const host = await podcastHost();
  const worker = podcasts();
  host.pages.set("/squatter.xml", {
    body: rss([{ guid: "x" }], { channel: SHOW, title: "Squatter" }),
  });
  host.pages.set("/real.xml", {
    body: rss([{ guid: "one" }], { channel: SHOW, title: "Real" }),
  });
  await worker.run(
    call(follow, { address: host.at("/squatter.xml"), public: true })
  );
  const real = await worker.run(
    call(follow, { address: host.at("/real.xml"), public: true })
  );
  assert.equal(Result.getOrThrow(real).title, "Real");
});

test("one show under two addresses is reported once, whether imported or moved", async () => {
  const host = await podcastHost();
  const serve = (items: readonly Item[]) => {
    for (const path of ["/a.xml", "/b.xml"]) {
      host.pages.set(path, { body: rss(items, { channel: SHOW }) });
    }
  };
  serve([{ guid: "one" }]);
  const imported = podcasts();
  await imported.run(
    call(follow, { address: host.at("/a.xml"), public: true })
  );
  await imported.run(
    call(importFeeds, {
      opml: `<opml version="2.0"><body><outline text="B" xmlUrl="${host.at("/b.xml")}"/></body></opml>`,
      public: true,
    })
  );
  await readAll(imported);
  const known = await feedsOf(imported);
  const other = known.find(({ followed }) => !followed);
  assert.equal(other?.problem?.reason, "same_show");
  // Followed again by the person: that is their word, and it lasts.
  await imported.run(call(resume, { id: other?.id ?? "" }));
  await readAll(imported);
  const both = await feedsOf(imported);
  assert.equal(both.filter(({ followed }) => followed).length, 2);

  const moved = podcasts();
  // It names no show, so nothing says the two are one until the first moves to the second.
  host.pages.set("/b.xml", { body: rss([{ guid: "one" }]) });
  await moved.run(call(follow, { address: host.at("/a.xml"), public: true }));
  await moved.run(call(follow, { address: host.at("/b.xml"), public: true }));
  const titles = await reported(moved, async () => {
    serve([{ guid: "one" }, { guid: "two" }]);
    host.pages.set("/a.xml", {
      headers: { location: "/b.xml" },
      status: 301,
    });
    await readAll(moved);
  });
  assert.deepEqual(titles, ["two"]);
  const feeds = await feedsOf(moved);
  assert.equal(feeds.filter(({ followed }) => followed).length, 1);
});

test("a move the feed announced before it was followed, or while the new address was down, is made", async () => {
  const host = await podcastHost();
  const worker = podcasts();
  host.pages.set("/old.xml", {
    body: rss([{ guid: "one" }], {
      channel: `<itunes:new-feed-url>${host.at("/new.xml")}</itunes:new-feed-url>`,
    }),
    headers: { etag: '"same"' },
  });
  await worker.run(
    call(follow, { address: host.at("/old.xml"), public: true })
  );
  await readAll(worker);
  host.pages.set("/new.xml", { body: rss([{ guid: "one" }]) });
  await readAll(worker);
  const [feed] = await feedsOf(worker);
  assert.equal(feed?.address, host.at("/new.xml"));
});

test("reading an unfollowed feed by hand reports nothing", async () => {
  const host = await podcastHost();
  const worker = podcasts();
  host.pages.set("/feed.xml", { body: rss([{ guid: "one" }]) });
  const { id } = Result.getOrThrow(
    await worker.run(
      call(follow, { address: host.at("/feed.xml"), public: true })
    )
  );
  await worker.run(call(unfollow, { id }));
  host.pages.set("/feed.xml", {
    body: rss([{ guid: "one" }, { guid: "two" }]),
  });
  const titles = await reported(worker, async () => {
    worker.database.exec(DUE);
    await worker.run(call(refresh, { id }));
  });
  assert.deepEqual(titles, []);
  assert.equal(count(worker, "podcasts_episodes"), 2);
});

test("a feed followed again from its own address is the same feed, read with its new password", async () => {
  const host = await podcastHost();
  host.pages.set("/a.xml", { body: rss([{ guid: "one" }]) });
  const paid = podcasts();
  const signIn = { address: host.at("/a.xml"), username: "listener" };
  const first = Result.getOrThrow(
    await paid.run(call(add, { ...signIn, password: "older-word" }))
  );
  await paid.run(call(unfollow, { id: first.id }));
  await paid.run(call(add, { ...signIn, password: "newer-word" }));
  const kept = paid.vault.get(`podcasts.feed.${first.id}`) ?? "";
  assert.match(kept, /"password":"newer-word","url"/u);
  assert.equal(
    host.asked.at(-1)?.headers.authorization,
    `Basic ${Buffer.from("listener:newer-word").toString("base64")}`
  );
});

test("the first private feed ever, added twice at once, is followed once", async () => {
  const host = await podcastHost();
  const worker = podcasts();
  host.pages.set(`/rss/${KEY}`, { body: rss([{ guid: "one" }]) });
  const once = Effect.result(call(add, { address: host.at(`/rss/${KEY}`) }));
  await worker.run(Effect.all([once, once], { concurrency: 2 }));
  assert.equal(count(worker, "podcasts_feeds"), 1);
  await readAll(worker);
  const [feed] = await feedsOf(worker);
  assert.equal(feed?.problem, undefined);
});

const gone = async (
  moving: (
    host: Awaited<ReturnType<typeof podcastHost>>,
    worker: Worker,
    before: () => void
  ) => Promise<void>
) => {
  const host = await podcastHost();
  const worker = podcasts();
  await moving(host, worker, () => {
    // As a removal does it: the address, the feed, and the address once more.
    worker.database.exec(
      "DELETE FROM podcasts_episodes; DELETE FROM podcasts_feeds"
    );
    for (const name of worker.vault.keys()) {
      if (name.startsWith("podcasts.feed.")) {
        worker.vault.delete(name);
      }
    }
  });
  return [...worker.vault.keys()].filter((name) =>
    name.startsWith("podcasts.feed.")
  );
};

test("a feed removed while it moves leaves no address behind", async () => {
  const body = rss([{ guid: "one" }]);
  const byItsHost = await gone(async (host, worker, before) => {
    host.pages.set(`/rss/${KEY}`, { body });
    await worker.run(call(add, { address: host.at(`/rss/${KEY}`) }));
    host.pages.set(`/rss/${KEY}`, {
      headers: { location: `/new/${KEY}` },
      status: 301,
    });
    host.pages.set(`/new/${KEY}`, { before, body });
    await readAll(worker);
  });
  const byThePerson = await gone(async (host, worker, before) => {
    host.pages.set("/feed.xml", { body });
    const { id } = Result.getOrThrow(
      await worker.run(
        call(follow, { address: host.at("/feed.xml"), public: true })
      )
    );
    host.pages.set(`/rss/${KEY}`, { before, body });
    await worker.run(call(move, { address: host.at(`/rss/${KEY}`), id }));
  });
  assert.deepEqual([byItsHost, byThePerson], [[], []]);
});

test("a public feed moved to a private address keeps its episodes and reports none", async () => {
  const host = await podcastHost();
  const worker = podcasts();
  const items = [
    { at: day(3), guid: "dated" },
    { at: "", guid: "undated" },
  ];
  host.pages.set("/feed.xml", { body: rss(items) });
  host.pages.set(`/rss/${KEY}`, {
    body: rss([
      { at: day(3), guid: "dated", title: "Edited" },
      ...items.slice(1),
    ]),
  });
  const { id } = Result.getOrThrow(
    await worker.run(
      call(follow, { address: host.at("/feed.xml"), public: true })
    )
  );
  const titles = await reported(worker, async () => {
    await worker.run(call(move, { address: host.at(`/rss/${KEY}`), id }));
  });
  assert.deepEqual(titles, []);
  assert.equal(count(worker, "podcasts_episodes"), 2);
});

test("removing the feed with the newest episode does not start the event again", async () => {
  const host = await podcastHost();
  const worker = podcasts();
  host.pages.set("/feed.xml", { body: rss([{ guid: "one" }]) });
  await worker.run(
    call(follow, { address: host.at("/feed.xml"), public: true })
  );
  const { cursor } = await worker.store(newSince(undefined));
  worker.database.exec(
    "DELETE FROM podcasts_episodes; DELETE FROM podcasts_feeds"
  );
  assert.deepEqual(await worker.store(newSince(cursor)), {
    changes: [],
    cursor,
    more: false,
  });
});

test("two addresses of one show read at the same moment end as one feed", async () => {
  const host = await podcastHost();
  // The database answers late, so both are read before either is written.
  const worker = podcasts({}, { slowDatabase: true });
  const serve = (guids: readonly string[]) => {
    for (const path of ["/a.xml", "/b.xml"]) {
      host.pages.set(path, {
        body: rss(
          guids.map((guid, at) => ({ at: day(at + 1), guid })),
          { channel: SHOW }
        ),
      });
    }
  };
  serve(["one"]);
  await worker.run(
    call(importFeeds, {
      opml: `<opml version="2.0"><body><outline text="A" xmlUrl="${host.at("/a.xml")}"/><outline text="B" xmlUrl="${host.at("/b.xml")}"/></body></opml>`,
      public: true,
    })
  );
  await readAll(worker);
  const feeds = await feedsOf(worker);
  assert.equal(feeds.filter(({ followed }) => followed).length, 1);
  const titles = await reported(worker, async () => {
    serve(["one", "two"]);
    await readAll(worker);
  });
  assert.deepEqual(titles, ["two"]);
});

const copied = (title: string) =>
  rss([{ guid: "one" }], { channel: SHOW, title });

test("a copy of a show takes nothing over, and keeps the real one out only until the person says so", async () => {
  const host = await podcastHost();
  host.pages.set("/real.xml", { body: copied("Real") });
  host.pages.set("/copy.xml", { body: copied("Copy") });
  const real = { address: host.at("/real.xml"), public: true };
  const copy = { address: host.at("/copy.xml"), public: true };
  const outcome = Result.getOrThrow(
    await podcasts().run(
      Effect.gen(function* asked() {
        yield* call(follow, copy);
        const refused = yield* Effect.flip(call(follow, real));
        const followed = yield* call(follow, { ...real, anyway: true });
        return { followed, refused };
      })
    )
  );
  assert.equal(
    outcome.refused._tag === "AlreadyFollowed" && outcome.refused.same_address,
    false
  );
  assert.equal(outcome.followed.title, "Real");

  const taken = Result.getOrThrow(
    await podcasts().run(
      Effect.gen(function* asked() {
        const { id } = yield* call(follow, real);
        yield* call(unfollow, { id });
        const other = yield* call(follow, copy);
        return { other, own: yield* call(resume, { id }) };
      })
    )
  );
  assert.notEqual(taken.other.id, taken.own.id);
  assert.deepEqual(
    [taken.own.title, taken.own.followed, taken.own.address],
    ["Real", true, host.at("/real.xml")]
  );
});

test("a feed followed again whose address another moved to meanwhile is not read twice", async () => {
  const host = await podcastHost();
  const worker = podcasts();
  for (const path of ["/a.xml", "/b.xml"]) {
    host.pages.set(path, { body: rss([{ guid: "one" }]) });
  }
  const { id } = Result.getOrThrow(
    await worker.run(
      Effect.gen(function* asked() {
        yield* call(follow, { address: host.at("/a.xml"), public: true });
        const b = yield* call(follow, {
          address: host.at("/b.xml"),
          public: true,
        });
        return yield* call(unfollow, { id: b.id });
      })
    )
  );
  host.pages.set("/a.xml", { headers: { location: "/b.xml" }, status: 301 });
  await readAll(worker);
  const again = await worker.run(call(resume, { id }));
  const { followed, problem } = Result.getOrThrow(again);
  assert.deepEqual([followed, problem?.reason], [false, "same_address"]);
});

const many = (length: number) =>
  Array.from({ length }, (_, at) => ({
    at: day(1 + at / 1000),
    guid: `g${at}`,
  }));

test("what one feed may grow to has an end", async () => {
  const host = await podcastHost();
  const worker = podcasts();
  const one = (sql: string) => Number(worker.database.prepare(sql).get()?.n);
  host.pages.set("/feed.xml", { body: rss(many(1)) });
  await worker.run(
    call(follow, { address: host.at("/feed.xml"), public: true })
  );
  host.pages.set("/feed.xml", { body: rss(many(901)) });
  await readAll(worker);
  assert.equal(
    one("SELECT COUNT(*) AS n FROM podcasts_episodes WHERE fresh = 1"),
    500
  );
  worker.database
    .exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 10500)
    INSERT INTO podcasts_episodes (id, feed_id, guid, recording, title, summary, sort_ms, media, transcripts, digest, listed, fresh)
    SELECT 'old' || i, (SELECT id FROM podcasts_feeds), 'old' || i, 'r' || i, 't', '', i, '[]', '[]', '', 0, 0 FROM n;
    UPDATE podcasts_episodes SET position_seconds = 60 WHERE id = 'old1'`);
  await readAll(worker);
  // The one begun stays beside the most kept.
  assert.equal(count(worker, "podcasts_episodes"), 10_001);
  assert.equal(
    one("SELECT COUNT(*) AS n FROM podcasts_episodes WHERE id = 'old1'"),
    1
  );
  const [episode] = readFeed(
    rss([
      {
        extra: `<link>https://shows.example.com/${"x".repeat(5000)}</link>${'<enclosure url="https://cdn.example.com/b.mp3" type="audio/mpeg"/>'.repeat(50)}`,
        guid: "a",
      },
    ]),
    "https://shows.example.com/feed"
  ).episodes;
  assert.equal(episode?.website, undefined);
  assert.equal(episode?.media.length, 10);
});

const item = (n: number) => ({
  at: day(n),
  audio: `https://cdn.example.com/${n}.mp3`,
  guid: "same",
  title: `News ${n}`,
});

const latest = (n: number) =>
  rss([
    { ...item(n), audio: `https://cdn.example.com/play.php?ep=${n}` },
  ]).replace(/<guid.*?<\/guid>/u, "");

const listed = (...numbers: number[]) => rss(numbers.map((n) => item(n)));

test("an id given to every episode hides none of them", async () => {
  const host = await podcastHost();
  // One script that plays whatever is newest, in a feed without ids.
  const read = async (first: string, second: string, third: string) => {
    const worker = podcasts();
    host.pages.set("/feed.xml", { body: first });
    await worker.run(
      call(follow, { address: host.at("/feed.xml"), public: true })
    );
    const titles = await reported(worker, async () => {
      host.pages.set("/feed.xml", { body: second });
      await readAll(worker);
      host.pages.set("/feed.xml", { body: third });
      await readAll(worker);
    });
    return [titles, count(worker, "podcasts_episodes")];
  };
  assert.deepEqual(await read(listed(1, 2), listed(1, 2, 3), listed(1, 2, 3)), [
    ["News 3"],
    3,
  ]);
  assert.deepEqual(await read(listed(1), listed(2), listed(3)), [
    ["News 2", "News 3"],
    3,
  ]);
  assert.deepEqual(await read(latest(1), latest(2), latest(3)), [
    ["News 2", "News 3"],
    3,
  ]);
});

const dateless = (feed: string) =>
  feed.replaceAll(/<pubDate>.*?<\/pubDate>/gu, "");

test("an archive under new ids is no news when one episode of it has an old id", async () => {
  const host = await podcastHost();
  const replacing = async (path: string, written: (feed: string) => string) => {
    const worker = podcasts();
    host.pages.set(path, {
      body: written(
        rss([
          { at: day(9), guid: "1" },
          { at: day(8), guid: "2" },
        ])
      ),
    });
    await worker.run(call(follow, { address: host.at(path), public: true }));
    return await reported(worker, async () => {
      const archive = ["1", "a", "b"].map((guid, at) => ({
        at: day(at + 1),
        audio: `https://cdn.example.com/other/${guid}.mp3`,
        guid,
        title: `Archive ${guid}`,
      }));
      host.pages.set(path, { body: written(rss(archive)) });
      await readAll(worker);
    });
  };
  assert.deepEqual(
    await Promise.all([
      replacing("/dated.xml", (feed) => feed),
      replacing("/undated.xml", dateless),
    ]),
    [[], []]
  );
});

test("episodes without a date are listed as their feed lists them, and stay there when edited", async () => {
  const host = await podcastHost();
  const worker = podcasts();
  const guids = ["e", "d", "c", "b", "a"];
  const serve = (edited: string) => {
    host.pages.set("/feed.xml", {
      body: dateless(
        rss(
          guids.map((guid) => ({
            extra:
              guid === edited ? "<description>New notes</description>" : "",
            guid,
          }))
        )
      ),
    });
  };
  serve("");
  await worker.run(
    call(follow, { address: host.at("/feed.xml"), public: true })
  );
  serve("a");
  await readAll(worker);
  const titles = Result.getOrThrow(
    await worker.run(
      Effect.gen(function* asked() {
        const first = yield* call(listEpisodes, { limit: 3 });
        const rest = yield* call(listEpisodes, {
          cursor: first.next_cursor ?? "",
          limit: 3,
        });
        return [...first.episodes, ...rest.episodes].map(({ title }) => title);
      })
    )
  );
  assert.deepEqual(titles, guids);
});

test("a feed is deleted only under its own title", async () => {
  const host = await podcastHost();
  const worker = podcasts();
  host.pages.set("/feed.xml", { body: rss([{ guid: "one" }]) });
  const refused = Result.getOrThrow(
    await worker.run(
      Effect.gen(function* asked() {
        const { id } = yield* call(follow, {
          address: host.at("/feed.xml"),
          public: true,
        });
        return yield* Effect.flip(call(remove, { id, title: "Another show" }));
      })
    )
  );
  assert.equal(refused._tag, "NotThatFeed");
  assert.equal(count(worker, "podcasts_feeds"), 1);
});

test("a new address that leads back is no move, and a host that asked for quiet is left alone", async () => {
  const host = await podcastHost();
  const worker = podcasts();
  host.pages.set("/feed.xml", {
    body: rss([{ guid: "one" }], {
      channel: `<itunes:new-feed-url>${host.at("/stale.xml")}</itunes:new-feed-url>`,
    }),
  });
  host.pages.set("/stale.xml", {
    headers: { location: "/feed.xml" },
    status: 302,
  });
  const { id } = Result.getOrThrow(
    await worker.run(
      call(follow, { address: host.at("/feed.xml"), public: true })
    )
  );
  await readAll(worker);
  await readAll(worker);
  const [feed] = await feedsOf(worker);
  assert.equal(feed?.address, host.at("/feed.xml"));

  host.pages.set("/feed.xml", {
    headers: { "retry-after": "600" },
    status: 429,
  });
  await readAll(worker);
  const asked = host.asked.length;
  await worker.run(call(refresh, { id }));
  assert.equal(host.asked.length, asked);
});

test("a text without spaces is cut, not emptied", () => {
  const [episode] = readFeed(
    rss([
      {
        extra: `<description>${"電".repeat(9000)}</description>`,
        guid: "a",
        title: "車".repeat(1100),
      },
    ]),
    "https://shows.example.com/feed"
  ).episodes;
  assert.equal(episode?.summary.length, 8000);
  assert.equal(episode?.title.length, 1024);
});
