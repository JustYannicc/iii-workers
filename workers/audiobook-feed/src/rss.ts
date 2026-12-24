// A podcast feed is RSS 2.0 with Apple's itunes namespace, which every podcast app reads, and the
// Podcasting 2.0 namespace for chapters, which newer apps read. Each audio file of a book is one
// episode: a book copied from Audible is one file with its chapters inside, a book brought over
// from elsewhere may be one file per chapter. GUIDs are `<asin>` for a whole book and
// `<asin>-NNN` for a part, numbered from 000, so an app that sees the same book again does not
// list it twice.
import type { Book } from "./contracts.ts";

const ITUNES = "http://www.itunes.com/dtds/podcast-1.0.dtd";
const PODCAST = "https://podcastindex.org/namespace/1.0";
const ATOM = "http://www.w3.org/2005/Atom";

const escape = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    // Characters XML 1.0 does not allow at all.
    // oxlint-disable-next-line no-control-regex -- the point is to remove them.
    .replaceAll(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/gu, "");

const element = (name: string, text: string | undefined) =>
  text === undefined || text === "" ? "" : `<${name}>${escape(text)}</${name}>`;

/** h:mm:ss, as itunes:duration takes it. */
export const duration = (ms: number) => {
  const total = Math.round(ms / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  return `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
};

/** Where the routes live, from the feed worker's address and the book. */
export interface Links {
  readonly feed: string;
  readonly audio: (asin: string, part: number) => string;
  readonly cover: (asin: string) => string;
  readonly chapters: (asin: string) => string;
  readonly home: string;
}

export interface Channel {
  readonly title: string;
  readonly description: string;
  readonly author: string;
  /** The channel's picture: a book's cover, or the first book's for the library. */
  readonly cover: string | undefined;
  readonly serial: boolean;
}

const guid = (book: Book, part: number) =>
  book.files.length === 1
    ? book.asin
    : `${book.asin}-${String(part).padStart(3, "0")}`;

const episodes = (book: Book, links: Links, pubBase: number) =>
  book.files.map((file, index) => {
    const title =
      book.files.length === 1
        ? book.title
        : (file.title ?? `${book.title}, part ${index + 1}`);
    const cover = book.cover ? links.cover(book.asin) : undefined;
    return [
      "<item>",
      element("title", title),
      element("description", book.summary ?? book.title),
      `<enclosure url="${escape(links.audio(book.asin, index))}" length="${file.bytes}" type="${escape(file.content_type)}"/>`,
      `<guid isPermaLink="false">${escape(guid(book, index))}</guid>`,
      // Parts of a book a second apart, in order, so an app sorts them as the book has them.
      element("pubDate", new Date(pubBase + index * 1000).toUTCString()),
      file.duration_ms === undefined
        ? ""
        : element("itunes:duration", duration(file.duration_ms)),
      book.files.length === 1
        ? ""
        : element("itunes:episode", String(index + 1)),
      element("itunes:episodeType", "full"),
      element("itunes:author", book.authors.join(", ")),
      cover !== undefined && cover !== ""
        ? `<itunes:image href="${escape(cover)}"/>`
        : "",
      book.files.length === 1 && book.chapters.length > 0
        ? `<podcast:chapters url="${escape(links.chapters(book.asin))}" type="application/json+chapters"/>`
        : "",
      "</item>",
    ].join("");
  });

/** The feed for some books, newest first, as XML. */
export const render = (
  channel: Channel,
  books: readonly Book[],
  links: Links
) => {
  const items = books.flatMap((book) =>
    episodes(book, links, Date.parse(book.added_at) || 0)
  );
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<rss version="2.0" xmlns:itunes="${ITUNES}" xmlns:podcast="${PODCAST}" xmlns:atom="${ATOM}">`,
    "<channel>",
    `<atom:link href="${escape(links.feed)}" rel="self" type="application/rss+xml"/>`,
    element("title", channel.title),
    element("link", links.home),
    element("description", channel.description),
    element("itunes:author", channel.author),
    element("itunes:type", channel.serial ? "serial" : "episodic"),
    element("itunes:explicit", "false"),
    '<itunes:category text="Arts"><itunes:category text="Books"/></itunes:category>',
    // Never listed anywhere: a podcast directory that is handed this address must not index it.
    element("itunes:block", "Yes"),
    element("podcast:locked", "yes"),
    // One book in order, not a show: a player that knows the difference treats it as an audiobook.
    channel.serial ? element("podcast:medium", "audiobook") : "",
    channel.cover !== undefined && channel.cover !== ""
      ? `<itunes:image href="${escape(channel.cover)}"/><image><url>${escape(channel.cover)}</url>${element("title", channel.title)}${element("link", links.home)}</image>`
      : "",
    ...items,
    "</channel>",
    "</rss>",
  ].join("\n");
};

/** A book's chapters in the Podcasting 2.0 JSON chapters format. */
export const chaptersJson = (book: Book) => ({
  chapters: book.chapters.map((chapter) => ({
    startTime: chapter.start_ms / 1000,
    title: chapter.title,
  })),
  version: "1.2.0",
});
