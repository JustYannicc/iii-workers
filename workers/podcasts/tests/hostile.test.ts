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
  resume,
  unfollow,
} from "../src/contracts.ts";
import { newSince } from "../src/episodes.ts";
import { readDue } from "../src/feeds.ts";
import { readFeed } from "../src/read-feed.ts";
import { day, podcastHost, podcasts, rss } from "./harness.ts";
import type { Item } from "./harness.ts";

type Worker = ReturnType<typeof podcasts>;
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
  const start = performance.now();
  for (const piece of ["<", "<br ", " \n", "</p"]) {
    text(piece.repeat(200_000));
  }
  assert.ok(performance.now() - start < 2000);
  const cut = text(`${"x".repeat(7999)}😀${"y".repeat(100)}`);
  assert.equal(cut.isWellFormed(), true);
  assert.ok(text("word ".repeat(5000)).endsWith("word"));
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
  await worker.run(call(follow, { address: host.at("/feed.xml") }));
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
  await worker.run(call(follow, { address: host.at("/feed.xml") }));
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
  await worker.run(call(follow, { address: host.at("/feed.xml") }));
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
      await worker.run(call(follow, { address: host.at("/feed.xml") }));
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
  await worker.run(call(follow, { address: host.at("/squatter.xml") }));
  const real = await worker.run(
    call(follow, { address: host.at("/real.xml") })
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
  await imported.run(call(follow, { address: host.at("/a.xml") }));
  await imported.run(
    call(importFeeds, {
      opml: `<opml version="2.0"><body><outline text="B" xmlUrl="${host.at("/b.xml")}"/></body></opml>`,
    })
  );
  await readAll(imported);
  const known = await feedsOf(imported);
  const other = known.find(({ followed }) => !followed);
  assert.equal(other?.problem?.reason, "same_show");
  // Followed again while the other still is: read at once, and it says so again.
  const again = await imported.run(call(resume, { id: other?.id ?? "" }));
  assert.equal(Result.getOrThrow(again).followed, false);

  const moved = podcasts();
  // It names no show, so nothing says the two are one until the first moves to the second.
  host.pages.set("/b.xml", { body: rss([{ guid: "one" }]) });
  await moved.run(call(follow, { address: host.at("/a.xml") }));
  await moved.run(call(follow, { address: host.at("/b.xml") }));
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
  await worker.run(call(follow, { address: host.at("/old.xml") }));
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
    await worker.run(call(follow, { address: host.at("/feed.xml") }))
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

test("an unfollowed show followed again is taken up, at its new address and with its new password", async () => {
  const host = await podcastHost();
  const open = podcasts();
  for (const path of ["/a.xml", "/b.xml"]) {
    host.pages.set(path, { body: rss([{ guid: "one" }], { channel: SHOW }) });
  }
  const { id } = Result.getOrThrow(
    await open.run(call(follow, { address: host.at("/a.xml") }))
  );
  const again = Result.getOrThrow(
    await open.run(
      Effect.andThen(
        call(unfollow, { id }),
        call(follow, { address: host.at("/b.xml") })
      )
    )
  );
  assert.deepEqual(
    [again.id, again.followed, again.address],
    [id, true, host.at("/b.xml")]
  );

  const paid = podcasts();
  const signIn = { address: host.at("/a.xml"), username: "listener" };
  const first = Result.getOrThrow(
    await paid.run(call(add, { ...signIn, password: "older-word" }))
  );
  await paid.run(call(unfollow, { id: first.id }));
  await paid.run(call(add, { ...signIn, password: "newer-word" }));
  const kept = paid.vault.get(`podcasts.feed.${first.id}`) ?? "";
  assert.deepEqual(
    [kept.includes("older-word"), kept.includes("newer-word")],
    [false, true]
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
      await worker.run(call(follow, { address: host.at("/feed.xml") }))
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
    await worker.run(call(follow, { address: host.at("/feed.xml") }))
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
  await worker.run(call(follow, { address: host.at("/feed.xml") }));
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
