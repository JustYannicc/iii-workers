// The feed's XML: what a podcast app reads. A book copied from Audible is one episode with its
// chapters; a book brought over in parts is one episode per part, with the GUIDs the old feeds had.
import assert from "node:assert/strict";

import { test } from "vitest";

import type { Book } from "../src/contracts.ts";
import { linksFor } from "../src/routes.ts";
import { chaptersJson, duration, render } from "../src/rss.ts";

const whole: Book = {
  added_at: "2026-12-01T00:00:00.000Z",
  asin: "B0EXAMPLE1",
  authors: ["Ada Author"],
  chapters: [
    { length_ms: 60_000, start_ms: 0, title: "Opening" },
    { length_ms: 90_000, start_ms: 60_000, title: "Law 1 & <the rest>" },
  ],
  cover: { bucket: "media", key: "audible/B0EXAMPLE1/cover.jpg" },
  files: [
    {
      bucket: "media",
      bytes: 1234,
      content_type: "audio/mp4",
      duration_ms: 150_000,
      key: "audible/B0EXAMPLE1/book.m4b",
    },
  ],
  narrators: ["Someone"],
  title: "The Quiet Harbour",
};

const parts: Book = {
  added_at: "2026-01-01T00:00:00.000Z",
  asin: "B0EXAMPLE2",
  authors: ["Bo Writer"],
  chapters: [],
  files: [
    {
      bucket: "media",
      bytes: 10,
      content_type: "audio/mpeg",
      duration_ms: 61_000,
      key: "imported/B0EXAMPLE2/000.mp3",
      title: "Part One",
    },
    {
      bucket: "media",
      bytes: 20,
      content_type: "audio/mpeg",
      key: "imported/B0EXAMPLE2/001.mp3",
    },
  ],
  narrators: [],
  title: "Tidewater",
};

// Without a kept token hash, links carry no token: the routes' tests cover the tokens.
const links = linksFor(
  "https://localhost:8443/",
  "library",
  "https://localhost:8443/audiobooks/feed"
);

test("a whole book is one episode with its chapters, escaped, never listed in a directory", () => {
  const xml = render(
    {
      author: "Ada Author",
      cover: links.cover(whole.asin),
      description: "d",
      serial: true,
      title: whole.title,
    },
    [whole],
    links
  );
  assert.match(
    xml,
    /<enclosure url="https:\/\/localhost:8443\/audiobooks\/books\/B0EXAMPLE1\/audio\/0" length="1234" type="audio\/mp4"\/>/u
  );
  assert.match(xml, /<guid isPermaLink="false">B0EXAMPLE1<\/guid>/u);
  assert.match(
    xml,
    /<podcast:chapters url="https:\/\/localhost:8443\/audiobooks\/books\/B0EXAMPLE1\/chapters"/u
  );
  assert.match(xml, /<itunes:duration>0:02:30<\/itunes:duration>/u);
  assert.match(xml, /<itunes:block>Yes<\/itunes:block>/u);
  assert.match(xml, /<itunes:type>serial<\/itunes:type>/u);
  assert.match(xml, /<podcast:medium>audiobook<\/podcast:medium>/u);
  assert.doesNotMatch(
    xml,
    /token|https:[^"<]*\?/u,
    "no token or query in any address"
  );
  assert.equal(xml.match(/<item>/gu)?.length, 1);
});

test("a book in parts is an episode per part, in order, with the old feeds' GUIDs", () => {
  const xml = render(
    {
      author: "a",
      cover: undefined,
      description: "d",
      serial: false,
      title: "Audiobooks",
    },
    [whole, parts],
    links
  );
  assert.equal(xml.match(/<item>/gu)?.length, 3);
  assert.doesNotMatch(xml, /podcast:medium/u, "the library is no one book");
  assert.match(xml, /<guid isPermaLink="false">B0EXAMPLE2-000<\/guid>/u);
  assert.match(xml, /<guid isPermaLink="false">B0EXAMPLE2-001<\/guid>/u);
  assert.match(xml, /<title>Part One<\/title>/u);
  assert.match(xml, /<title>Tidewater, part 2<\/title>/u);
  assert.match(xml, /<itunes:episode>2<\/itunes:episode>/u);
  // Parts a second apart, so an app sorts them as the book has them.
  assert.match(
    xml,
    /Thu, 01 Jan 2026 00:00:00 GMT[\s\S]*Thu, 01 Jan 2026 00:00:01 GMT/u
  );
});

test("chapters are Podcasting 2.0 JSON, and durations read as h:mm:ss", () => {
  assert.deepEqual(chaptersJson(whole), {
    chapters: [
      { startTime: 0, title: "Opening" },
      { startTime: 60, title: "Law 1 & <the rest>" },
    ],
    version: "1.2.0",
  });
  assert.equal(duration(3_725_400), "1:02:05");
});

test("text with markup or characters XML forbids comes out as text", () => {
  const xml = render(
    {
      author: "a",
      cover: undefined,
      description: "d",
      serial: true,
      title: "x",
    },
    [
      {
        ...whole,
        summary: "A <b>bold</b> \u0001claim & more",
        title: 'He said "no"',
      },
    ],
    links
  );
  assert.match(xml, /<title>He said &quot;no&quot;<\/title>/u);
  assert.match(xml, /A &lt;b&gt;bold&lt;\/b&gt; claim &amp; more/u);
  assert.ok(!xml.includes("\u0001"), "control characters are left out");
});
