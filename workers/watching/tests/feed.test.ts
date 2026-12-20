import assert from "node:assert/strict";

import { call } from "iii-effect";
import { test } from "vitest";

import { parseFeed } from "../src/contracts.ts";
import { withWatching } from "../src/testing.ts";

const channelId = "f0337712-6613-5c8c-8f14-2e24af3f834c";
const podcast = `<p:guid>${channelId}</p:guid>`;
const rss = (items: string, extra = podcast) =>
  `<rss version="2.0" xmlns:p="https://podcastindex.org/namespace/1.0">
    <channel><title>Field &amp; Forest</title>${extra}${items}</channel>
  </rss>`;
const enclosure =
  '<enclosure type="audio/mpeg" url="https://example.org/audio.mp3"/>';
const episode = (guid: string, links = enclosure) =>
  `<item><title><![CDATA[First <steps>]]></title><guid>${guid}</guid>${links}</item>`;

const read = async (
  xml: string,
  options: { cursor?: string; limit?: number; feed_key?: string } = {}
) => {
  const { events, raised, run } = withWatching();
  const result = await run(call(parseFeed, { xml, ...options }));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(raised, []);
  assert.doesNotMatch(JSON.stringify(events), /Field|example\.org|steps/u);
  return result.success;
};

const refused = async (xml: string, reason: string, cursor?: string) => {
  const { events, run } = withWatching();
  const result = await run(
    call(parseFeed, cursor === undefined ? { xml } : { xml, cursor })
  );
  assert.ok(result._tag === "Failure" && result.failure._tag === "FeedRefused");
  assert.equal(result.failure.reason, reason);
  assert.doesNotMatch(
    JSON.stringify([result.failure, events]),
    /Field|example\.org|steps/u
  );
};

test("RSS keeps the item identity through moves and edits while returning current links", async () => {
  const links = `${enclosure}
    <enclosure type="video/mp4" url="https://example.org/video.mp4"/>
    <p:chapters type="application/json+chapters" url="https://example.org/chapters"/>
    <p:transcript type="text/vtt" url="https://example.org/captions"/>
    <p:transcript xmlns:p="urn:other" type="text/plain" url="https://example.org/ignored"/>`;
  const xml = rss(
    episode("A", links),
    `${podcast}<p:medium>audiobook</p:medium>`
  );
  const book = await read(xml);
  assert.equal(book.medium, "audiobook");
  assert.equal(book.title, "Field & Forest");
  assert.equal(book.feed_id, `podcast:${channelId}`);
  const [part] = book.episodes;
  assert.ok(part);
  assert.equal(part.item.title, "First <steps>");
  assert.deepEqual(
    part.enclosures.map((link) => link.type),
    ["audio/mpeg", "video/mp4"]
  );
  assert.deepEqual(part.chapters, [
    { type: "application/json+chapters", url: "https://example.org/chapters" },
  ]);
  assert.deepEqual(part.transcripts, [
    { type: "text/vtt", url: "https://example.org/captions" },
  ]);
  const moved = await read(
    xml.replace("audio.mp3", "edit.mp3").replace("Field", "Hill"),
    { feed_key: "alias" }
  );
  assert.equal(moved.episodes[0]?.item.id, part.item.id);
  assert.equal(moved.episodes[0]?.item.url, "https://example.org/edit.mp3");
});

test("a feed without a channel GUID needs a stable key and scopes item ids to it", async () => {
  const xml = rss(episode("1"), "");
  await refused(xml, "missing_feed_id");
  const one = await read(xml, { feed_key: "one" });
  const two = await read(xml, { feed_key: "two" });
  assert.equal(one.medium, "podcast");
  assert.equal(one.feed_id, "local:one");
  assert.notEqual(one.episodes[0]?.item.id, two.episodes[0]?.item.id);
});

test("page through usable items only and restart if the snapshot changes", async () => {
  const xml = rss(episode("A") + episode("") + episode("a"));
  const first = await read(xml, { limit: 1 });
  const cursor = first.next_cursor;
  assert.ok(cursor !== null);
  const last = await read(xml, { cursor });
  assert.equal(last.skipped, 1);
  assert.equal(last.next_cursor, null);
  assert.equal(last.episodes.length, 1);
  assert.notEqual(first.episodes[0]?.item.id, last.episodes[0]?.item.id);
  await refused(xml.replace("Field", "Hill"), "stale_cursor", cursor);
  await refused(xml, "stale_cursor", "bad");
  await refused(rss(episode("A") + episode("A")), "duplicate_item");
});

test("omit unsuitable references and ignore items inside foreign elements", async () => {
  const links = [
    "http://example.org/a",
    "https://example.org/a?x=1",
    "https://example.org/a#b",
    "https://name@example.org/a",
    "file:///a",
  ]
    .map((url) => `<enclosure type="audio/mpeg" url="${url}"/>`)
    .join("");
  const page = await read(
    rss(`${episode("A", links)}<p:other>${episode("B")}</p:other>`)
  );
  assert.equal(page.skipped, 1);
  assert.deepEqual(page.episodes, []);
});

test("reject malformed or ambiguous documents without echoing feed content", async () => {
  const cases = [
    rss(episode("A")).slice(0, -1),
    `<!DOCTYPE rss>${rss("")}`,
    rss("", "<p:guid>Field</p:guid>"),
    rss("", podcast + podcast),
    rss("<item><guid>Field</guid><guid>Forest</guid></item>"),
    rss("<a>".repeat(32) + "</a>".repeat(32)),
    rss("<a/>".repeat(16_384)),
  ];
  await Promise.all(
    cases.map(async (xml) => {
      await refused(xml, "invalid_feed");
    })
  );
});
