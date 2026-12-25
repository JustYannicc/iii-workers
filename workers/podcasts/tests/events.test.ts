// podcasts::on-episode: what is new since the feed was followed, in the order it came, once each
// from any place in the numbers; and the same episodes behind the watching layer.
import assert from "node:assert/strict";

import { Effect, Result } from "effect";
import { call } from "iii-effect";
import { fire } from "iii-effect-adapters/testing/schedule";
import { test } from "vitest";

import {
  addToList,
  follow,
  listItems,
  lists,
  progress,
  releases,
  resume,
  setProgress,
  setWatched,
  subscriptions,
  unfollow,
} from "../src/contracts.ts";
import { newSince } from "../src/episodes.ts";
import { readDue } from "../src/feeds.ts";
import { day, podcastHost, podcasts, rss } from "./harness.ts";

const recent = (daysAgo: number) =>
  new Date(Date.now() - daysAgo * 86_400_000).toUTCString();

test("a feed read once reports nothing, however often it is read", async () => {
  const host = await podcastHost();
  const { database, run, store } = podcasts();
  const once = call(follow, {
    address: host.at("/feed.xml"),
    once: true,
    public: true,
  });
  const start = await store(newSince(undefined));
  host.pages.set("/feed.xml", { body: rss([{ at: recent(3), guid: "one" }]) });
  await run(once);
  host.pages.set("/feed.xml", {
    body: rss([
      { at: recent(1), guid: "two" },
      { at: recent(3), guid: "one" },
    ]),
  });
  database.exec("UPDATE podcasts_feeds SET checked_ms = 1");
  const again = Result.getOrThrow(await run(once));
  assert.equal(again.episodes, 2);
  const { changes } = await store(newSince(start.cursor));
  assert.deepEqual(changes, []);
});

test("only what comes out after a feed was followed is new, oldest first, and an old one added late is not", async () => {
  const host = await podcastHost();
  const { database, run, store } = podcasts({ new_within_days: 30 });
  host.pages.set("/feed.xml", { body: rss([{ at: recent(9), guid: "one" }]) });
  const start = await store(newSince(undefined));
  const { id } = Result.getOrThrow(
    await run(call(follow, { address: host.at("/feed.xml"), public: true }))
  );
  const followed = await store(newSince(start.cursor));
  assert.deepEqual(followed.changes, []);

  host.pages.set("/feed.xml", {
    body: rss([
      { at: recent(1), guid: "three" },
      { at: recent(2), guid: "two" },
      { at: recent(9), guid: "one" },
      { at: recent(400), guid: "from the archive" },
    ]),
  });
  database.exec("UPDATE podcasts_feeds SET next_ms = 0");
  await run(fire(readDue));
  const found = await store(newSince(followed.cursor));
  assert.deepEqual(
    found.changes.map(({ show, title }) => [show, title]),
    [
      ["Night Trains", "two"],
      ["Night Trains", "three"],
    ]
  );
  for (const { episode_id, event_id } of found.changes) {
    assert.equal(event_id, `podcasts/${episode_id}`);
  }
  // A held look asks again from the same place and finds the same.
  assert.deepEqual(await store(newSince(followed.cursor)), found);
  const nothing = await store(newSince(found.cursor));
  assert.deepEqual(nothing.changes, []);

  // What came out while it was unfollowed is kept, not reported.
  await run(call(unfollow, { id }));
  host.pages.set("/feed.xml", {
    body: rss([
      { at: recent(0), guid: "four" },
      { at: recent(1), guid: "three" },
    ]),
  });
  await run(Effect.andThen(call(resume, { id }), fire(readDue)));
  const later = await store(newSince(found.cursor));
  assert.deepEqual(later.changes, []);
});

test("a feed whose every id, file and title is replaced reports no archive; one that lists only its latest reports each", async () => {
  const host = await podcastHost();
  const { database, run, store } = podcasts();
  const readAs = async (items: Parameters<typeof rss>[0]) => {
    host.pages.set("/feed.xml", { body: rss(items) });
    database.exec("UPDATE podcasts_feeds SET next_ms = 0");
    const { cursor } = await store(newSince(undefined));
    await run(fire(readDue));
    const { changes } = await store(newSince(cursor));
    return changes.map(({ title }) => title);
  };
  host.pages.set("/feed.xml", { body: rss([{ at: day(3), guid: "a" }]) });
  await run(call(follow, { address: host.at("/feed.xml"), public: true }));
  assert.deepEqual(await readAs([{ at: day(4), guid: "b" }]), ["b"]);
  assert.deepEqual(
    await readAs([
      { at: day(5), guid: "x3" },
      { at: day(2), guid: "x2" },
      { at: "", guid: "x1" },
    ]),
    ["x3"]
  );
});

test("one feed followed twice at the same moment is followed once", async () => {
  const host = await podcastHost();
  const { database, run } = podcasts();
  host.pages.set("/feed.xml", { body: rss([{ guid: "one" }]) });
  const once = Effect.result(
    call(follow, { address: host.at("/feed.xml"), public: true })
  );
  const both = Result.getOrThrow(
    await run(Effect.all([once, once], { concurrency: 2 }))
  );
  assert.equal(both.filter((each) => Result.isSuccess(each)).length, 1);
  const kept = database
    .prepare("SELECT COUNT(*) AS n FROM podcasts_episodes")
    .get();
  assert.equal(kept?.n, 1);
});

test("more new episodes than a page are read on, none twice and none left out", async () => {
  const host = await podcastHost();
  const { database, run, store } = podcasts();
  host.pages.set("/feed.xml", { body: rss([{ guid: "first" }]) });
  await run(call(follow, { address: host.at("/feed.xml"), public: true }));
  const { cursor } = await store(newSince(undefined));
  const guids = Array.from({ length: 120 }, (_, at) => `e${at}`);
  host.pages.set("/feed.xml", {
    body: rss(guids.map((guid, at) => ({ at: day(at + 2), guid }))),
  });
  database.exec("UPDATE podcasts_feeds SET next_ms = 0");
  await run(fire(readDue));
  const titles = await store(
    Effect.gen(function* readOn() {
      const found: (string | undefined)[] = [];
      let from = cursor;
      let more = true;
      while (more) {
        const page = yield* newSince(from);
        found.push(...page.changes.map(({ title }) => title));
        from = page.cursor;
        more = page.more === true;
      }
      return found;
    })
  );
  assert.deepEqual(titles, guids);
});

test("a database that starts its numbers again starts the look again, saying so", async () => {
  const { store } = podcasts();
  assert.deepEqual(await store(newSince("77")), {
    changes: [],
    cursor: "0",
    restarted: "token_dropped",
  });
});

test("behind the watching layer: shows, releases, where the person is and what they began", async () => {
  const host = await podcastHost();
  const { run } = podcasts();
  host.pages.set("/feed.xml", {
    body: rss([
      {
        at: day(1),
        extra: "<itunes:duration>1000</itunes:duration>",
        guid: "one",
      },
      {
        at: day(5),
        extra: "<itunes:duration>1000</itunes:duration>",
        guid: "two",
      },
    ]),
  });
  const seen = Result.getOrThrow(
    await run(
      Effect.gen(function* seen() {
        yield* call(follow, { address: host.at("/feed.xml"), public: true });
        const out = yield* call(releases, { since: "2026-12-04T00:00:00Z" });
        const all = yield* call(releases, {
          limit: 1,
          since: "2026-01-01T00:00:00Z",
        });
        const rest = yield* call(releases, {
          cursor: all.next_cursor ?? "",
          since: "2026-01-01T00:00:00Z",
        });
        const [two] = out.items;
        const [one] = rest.items;
        const ids = [one?.id ?? "", two?.id ?? ""];
        yield* call(setProgress, {
          item_id: ids[0] ?? "",
          position_seconds: 300,
        });
        yield* call(setProgress, {
          item_id: ids[1] ?? "",
          position_seconds: 980,
        });
        const begun = yield* call(listItems, { list: "continue" });
        const at = yield* call(progress, { item_ids: ids });
        yield* call(setWatched, { item_id: ids[0] ?? "", watched: true });
        return {
          at: at.progress
            .toSorted((a, b) => a.position_seconds - b.position_seconds)
            .map(({ finished, position_seconds }) => [
              position_seconds,
              finished,
            ]),
          begun: begun.entries.map(({ item }) => item.title),
          left: (yield* call(listItems, { list: "continue" })).entries.length,
          lists: (yield* call(lists, {})).lists.map(({ kind }) => kind),
          out: out.items.map(({ show, title }) => [show?.title, title]),
          pages: [all.items[0]?.title, one?.title, rest.next_cursor],
          refused: (yield* Effect.flip(
            call(addToList, { item_id: ids[0] ?? "", list: "continue" })
          ))._tag,
          shows: (yield* call(subscriptions, {})).subscriptions.map(
            ({ kind, name }) => [kind, name]
          ),
          stranger: (yield* Effect.flip(call(lists, { account: "other" })))
            .message,
        };
      })
    )
  );
  assert.deepEqual(seen, {
    at: [
      [300, false],
      [980, true],
    ],
    begun: ["one"],
    left: 0,
    lists: ["continue"],
    out: [["Night Trains", "two"]],
    pages: ["two", "one", null],
    refused: "NotPossible",
    shows: [["show", "Night Trains"]],
    stranger:
      "podcasts (account_not_found): Podcasts has no accounts but its own, podcasts.",
  });
});
