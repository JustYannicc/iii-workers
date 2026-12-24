// A feed's text as the one shape this worker keeps, whatever it was written in: RSS, RDF, Atom or
// JSON Feed, read by feedsmith, which forgives what real feeds get wrong and refuses external
// entities and deep nesting. Only items with something to hear or watch are kept. Nothing here
// opens a link, and everything a feed says is untrusted text.
import { parseFeed } from "feedsmith";

import { plain, titled } from "./text.ts";

/** One playable form of an episode: the recording itself, or another size or format of it. */
export interface Medium {
  readonly url: string;
  readonly type: string;
  readonly kind: "audio" | "video";
  readonly bytes?: number | undefined;
  readonly height?: number | undefined;
  readonly bitrate?: number | undefined;
}

/** Something a feed points at beside the recording: chapters, or a transcript. */
export interface Linked {
  readonly url: string;
  readonly type: string;
  readonly language?: string | undefined;
}

export interface ReadEpisode {
  /** The feed's own id for it, or the recording's address without its query when it gives none. */
  readonly guid: string;
  readonly title: string;
  readonly summary: string;
  readonly publishedMs?: number | undefined;
  readonly durationSeconds?: number | undefined;
  readonly season?: number | undefined;
  readonly number?: number | undefined;
  readonly type?: string | undefined;
  readonly image?: string | undefined;
  readonly website?: string | undefined;
  readonly media: readonly [Medium, ...Medium[]];
  readonly chapters?: Linked | undefined;
  readonly transcripts: readonly Linked[];
}

export interface ReadFeed {
  readonly title: string;
  readonly author?: string | undefined;
  readonly description: string;
  readonly website?: string | undefined;
  readonly image?: string | undefined;
  readonly language?: string | undefined;
  /** The Podcasting 2.0 id, which stays when the feed moves. */
  readonly guid?: string | undefined;
  /** What the feed says it is: podcast unless it says otherwise, such as audiobook. */
  readonly medium: string;
  /** The address the feed gives for itself. */
  readonly self?: string | undefined;
  /** Where the publisher says the feed lives from now on. */
  readonly movedTo?: string | undefined;
  readonly episodes: readonly ReadEpisode[];
  /** Items left out: nothing to play, no title, or an id the feed used twice. */
  readonly skipped: number;
}

type Parsed = ReturnType<typeof parseFeed<string>>;
type Of<F extends Parsed["format"]> = Extract<
  Parsed,
  { readonly format: F }
>["feed"];
type RssItem = NonNullable<Of<"rss">["items"]>[number];
type AtomEntry = NonNullable<Of<"atom">["entries"]>[number];
type JsonItem = NonNullable<Of<"json">["items"]>[number];

interface FoundLink {
  readonly url?: string;
  readonly type?: string;
  readonly language?: string;
}

/** What a feed is read with: its address, and what in a private one's could be the key. */
interface Reading {
  readonly base: string;
  readonly keys: RegExp | undefined;
}

/** What an item may offer before it is known to be an episode. */
interface Found {
  readonly guid: string | undefined;
  readonly title: string | undefined;
  readonly summary: string | undefined;
  readonly published: string | undefined;
  readonly durationSeconds: number | undefined;
  readonly season?: number | undefined;
  readonly number?: number | undefined;
  readonly type?: string | undefined;
  readonly image: string | undefined;
  readonly website: string | undefined;
  readonly media: readonly {
    readonly url: string | undefined;
    readonly type: string | undefined;
    readonly bytes?: number | undefined;
    readonly height?: number | undefined;
    readonly bitrate?: number | undefined;
  }[];
  readonly chapters?: FoundLink | undefined;
  readonly transcripts?: readonly FoundLink[] | undefined;
}

const MOST_TITLE = 1024;
const MOST_SUMMARY = 8000;
/** What one episode may bring along: a feed can write any number of anything. */
const MOST_ADDRESS = 2048;
const MOST_MEDIA = 10;
const MOST_LINKED = 20;

const PLAYABLE = new Map(
  Object.entries({
    aac: "audio/aac",
    m4a: "audio/mp4",
    m4b: "audio/mp4",
    m4v: "video/mp4",
    mov: "video/quicktime",
    mp3: "audio/mpeg",
    mp4: "video/mp4",
    oga: "audio/ogg",
    ogg: "audio/ogg",
    opus: "audio/ogg",
    wav: "audio/wav",
    webm: "video/webm",
  })
);

/** A web address, made whole against the feed's own; anything else is no address. */
const webAddress = (value: string | undefined, base: string) => {
  const url = URL.parse(value?.trim() ?? "", base);
  return value !== undefined &&
    value.trim() !== "" &&
    (url?.protocol === "https:" || url?.protocol === "http:") &&
    url.href.length <= MOST_ADDRESS
    ? url.href
    : undefined;
};

/** A whole number an answer can carry; a feed can write any. */
const safe = (value: number) =>
  Number.isSafeInteger(value) ? value : undefined;

const whole = (value: number | undefined) =>
  value !== undefined && Number.isFinite(value) && value > 0
    ? safe(Math.round(value))
    : undefined;

/** One of the words a field may hold; anything else a feed writes there is left out. */
const oneOf = (value: string | undefined, words: ReadonlySet<string>) => {
  const said = value?.trim().toLowerCase() ?? "";
  return words.has(said) ? said : undefined;
};
const EPISODE_TYPES = new Set(["full", "trailer", "bonus"]);
/** What the Podcasting 2.0 medium tag may say, lists of them left aside. */
const MEDIUMS = new Set([
  "audiobook",
  "blog",
  "course",
  "film",
  "music",
  "newsletter",
  "podcast",
  "video",
]);

const languageOf = (value: string | undefined) =>
  /^[a-z]{2,3}(?:-[a-z0-9]{2,4}){0,2}$/iu.exec(value?.trim() ?? "")?.at(0);
const typeOf = (value: string | undefined) =>
  value?.split(";", 1).at(0)?.trim().toLowerCase() ?? "";
const MEDIA_TYPES =
  /^(?:audio\/(?:aac|aacp|flac|m4a|mp3|mp4|mpeg|mpeg3|ogg|opus|wav|webm|x-m4a|x-m4b|x-mp3|x-mpeg|x-wav)|video\/(?:3gpp|m4v|mp4|mpeg|ogg|quicktime|webm|x-m4v))$/u;
const LINKED_TYPES = new Set([
  "application/json",
  "application/json+chapters",
  "application/srt",
  "application/x-subrip",
  "text/html",
  "text/plain",
  "text/srt",
  "text/vtt",
]);

const EXTENSION = /\.(?<ext>[a-z0-9]{2,4})$/iu;

const mediumOf = (
  { bitrate, bytes, height, type, url }: Found["media"][number],
  base: string
): Medium | undefined => {
  const address = webAddress(url, base);
  if (address === undefined) {
    return undefined;
  }
  const extension = EXTENSION.exec(new URL(address).pathname)?.groups?.ext;
  const said = typeOf(type);
  const byEnding = PLAYABLE.get(extension?.toLowerCase() ?? "");
  // Many feeds name no type, or a generic one: the file's own ending says it then.
  const kind = /^(?:audio|video)(?=\/)/u.exec(said)?.at(0);
  const real = MEDIA_TYPES.test(said)
    ? said
    : (byEnding ?? (kind === undefined ? undefined : `${kind}/*`));
  return real === undefined
    ? undefined
    : {
        bitrate: whole(bitrate),
        bytes: whole(bytes),
        height: whole(height),
        kind: real.startsWith("video/") ? "video" : "audio",
        type: real,
        url: address,
      };
};

const linkedOf = (
  linked: FoundLink | undefined,
  base: string
): Linked | undefined => {
  const url = webAddress(linked?.url, base);
  return url === undefined
    ? undefined
    : {
        language: languageOf(linked?.language),
        type: oneOf(typeOf(linked?.type), LINKED_TYPES) ?? "",
        url,
      };
};

/** An address without what a host changes in it from one day to the next. */
export const withoutQuery = (address: string) => {
  const url = new URL(address);
  return `${url.origin}${url.pathname}`;
};

const episodeOf = (
  found: Found,
  { base, keys }: Reading
): ReadEpisode | undefined => {
  const [first, ...others] = found.media
    .slice(0, MOST_MEDIA)
    .flatMap((each) => mediumOf(each, base) ?? []);
  const title = plain(found.title, MOST_TITLE, keys);
  if (first === undefined || title === "") {
    return undefined;
  }
  const published = Date.parse(found.published ?? "");
  const guid = found.guid?.trim() ?? "";
  return {
    chapters: linkedOf(found.chapters, base),
    durationSeconds: whole(found.durationSeconds),
    guid,
    image: webAddress(found.image, base),
    media: [first, ...others],
    number: whole(found.number),
    publishedMs: Number.isNaN(published) ? undefined : published,
    season: whole(found.season),
    summary: plain(found.summary, MOST_SUMMARY, keys),
    title,
    transcripts: (found.transcripts ?? [])
      .slice(0, MOST_LINKED)
      .flatMap((each) => linkedOf(each, base) ?? []),
    type: oneOf(found.type, EPISODE_TYPES),
    website: webAddress(found.website, base),
  };
};

/** The values that stand more than once in a list. */
export const repeated = (values: readonly string[]) => {
  const seen = new Set<string>();
  return new Set(
    values.filter((value) => {
      const again = seen.has(value);
      seen.add(value);
      return again;
    })
  );
};

/**
 * Each episode with an id the feed tells it apart by. An id given to several recordings is none.
 * Without one, an episode is known by its title and its recording's address, whose query a host may
 * change each day; only where that leaves two alike do the query and the time count.
 */
const named = (episodes: readonly ReadEpisode[]) => {
  const recordings = new Map<string, Set<string>>();
  for (const { guid, media } of episodes) {
    const known = recordings.get(guid) ?? new Set();
    recordings.set(guid, known.add(media[0].url));
  }
  const own = ({ guid }: ReadEpisode) =>
    guid !== "" && recordings.get(guid)?.size === 1;
  const byName = ({ media, title }: ReadEpisode) =>
    JSON.stringify([withoutQuery(media[0].url), title]);
  const alike = repeated(
    episodes.flatMap((each) => (own(each) ? [] : [byName(each)]))
  );
  return episodes.map((episode) => {
    if (own(episode)) {
      return episode;
    }
    const name = byName(episode);
    const { media, publishedMs = null, title } = episode;
    return {
      ...episode,
      guid: alike.has(name)
        ? JSON.stringify([media[0].url, title, publishedMs])
        : name,
    };
  });
};

/** The recording itself, then the feed's other forms of it: a video, a smaller file. */
const rssMedia = ({ enclosures, podcast }: RssItem): Found["media"] => [
  ...(enclosures ?? []).map(({ length, type, url }) => ({
    bytes: length,
    type,
    url,
  })),
  ...(podcast?.alternateEnclosures ?? []).flatMap((each) =>
    (each.sources ?? []).map(({ contentType, uri }) => ({
      bitrate: each.bitrate,
      bytes: each.length,
      height: each.height,
      type: contentType ?? each.type,
      url: uri,
    }))
  ),
];

const fromRssItem = (item: RssItem): Found => {
  const { itunes = {}, podcast = {} } = item;
  return {
    chapters: podcast.chapters,
    durationSeconds: itunes.duration,
    guid: item.guid?.value,
    image: itunes.image,
    media: rssMedia(item),
    number: itunes.episode ?? podcast.episode?.number,
    published: item.pubDate,
    season: itunes.season ?? podcast.season?.number,
    summary: item.content?.encoded ?? item.description,
    title: item.title ?? itunes.title,
    transcripts: podcast.transcripts,
    type: itunes.episodeType,
    website: item.link,
  };
};

/** The address of an Atom feed's or entry's own page. */
const atomPage = (links: AtomEntry["links"]) =>
  links?.find(({ rel }) => rel === undefined || rel === "alternate")?.href;

const fromAtomEntry = (entry: AtomEntry): Found => ({
  durationSeconds: entry.itunes?.duration,
  guid: entry.id,
  image: entry.itunes?.image,
  media: (entry.links ?? [])
    .filter(({ rel }) => rel === "enclosure")
    .map(({ href, length, type }) => ({ bytes: length, type, url: href })),
  published: entry.published ?? entry.updated,
  summary: entry.content?.value ?? entry.summary?.value,
  title: entry.title?.value,
  website: atomPage(entry.links),
});

const fromJsonItem = (item: JsonItem): Found => ({
  durationSeconds: item.attachments?.[0]?.duration_in_seconds,
  guid: item.id,
  image: item.image,
  media: (item.attachments ?? []).map(({ mime_type, size_in_bytes, url }) => ({
    bytes: size_in_bytes,
    type: mime_type,
    url,
  })),
  published: item.date_published,
  summary: item.content_text ?? item.content_html ?? item.summary,
  title: item.title,
  website: item.url,
});

/** Newest first; an episode without a date comes after those that have one. */
const newestFirst = (a: ReadEpisode, b: ReadEpisode) =>
  (b.publishedMs ?? 0) - (a.publishedMs ?? 0);

/** Most episodes read of one feed, its newest: more than a daily show makes in 25 years. */
const MOST_EPISODES = 10_000;

const collected = (found: readonly Found[], reading: Reading) => {
  const seen = new Set<string>();
  const episodes = named(
    found.flatMap((each) => episodeOf(each, reading) ?? [])
  ).filter(({ guid }) => {
    const first = !seen.has(guid);
    seen.add(guid);
    return first;
  });
  return {
    episodes: episodes.toSorted(newestFirst).slice(0, MOST_EPISODES),
    skipped: found.length - Math.min(episodes.length, MOST_EPISODES),
  };
};

const UUID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/u;
const PODCAST = "podcast";

const fromRss = (feed: Of<"rss">, reading: Reading): ReadFeed => {
  const { itunes = {}, podcast = {} } = feed;
  const guid = podcast.guid?.trim().toLowerCase() ?? "";
  return {
    ...collected((feed.items ?? []).map(fromRssItem), reading),
    author: plain(itunes.author, MOST_TITLE, reading.keys),
    description: plain(feed.description, MOST_SUMMARY, reading.keys),
    guid: UUID.test(guid) ? guid : undefined,
    image: webAddress(itunes.image ?? feed.image?.url, reading.base),
    language: languageOf(feed.language),
    medium: oneOf(podcast.medium, MEDIUMS) ?? PODCAST,
    movedTo: webAddress(itunes.newFeedUrl, reading.base),
    self: webAddress(
      feed.atom?.links?.find(({ rel }) => rel === "self")?.href,
      reading.base
    ),
    title: plain(feed.title, MOST_TITLE, reading.keys),
    website: webAddress(feed.link, reading.base),
  };
};

const fromAtom = (feed: Of<"atom">, reading: Reading): ReadFeed => ({
  ...collected((feed.entries ?? []).map(fromAtomEntry), reading),
  author: plain(feed.authors?.[0]?.name, MOST_TITLE, reading.keys),
  description: plain(feed.subtitle?.value, MOST_SUMMARY, reading.keys),
  image: webAddress(feed.logo ?? feed.icon, reading.base),
  medium: PODCAST,
  title: plain(feed.title?.value, MOST_TITLE, reading.keys),
  website: webAddress(atomPage(feed.links), reading.base),
});

const fromJson = (feed: Of<"json">, reading: Reading): ReadFeed => ({
  ...collected((feed.items ?? []).map(fromJsonItem), reading),
  author: plain(feed.authors?.[0]?.name, MOST_TITLE, reading.keys),
  description: plain(feed.description, MOST_SUMMARY, reading.keys),
  image: webAddress(feed.icon ?? feed.favicon, reading.base),
  language: languageOf(feed.language),
  medium: PODCAST,
  title: plain(feed.title, MOST_TITLE, reading.keys),
  website: webAddress(feed.home_page_url, reading.base),
});

/** RDF (RSS 1.0) has no enclosures: a feed, with nothing in it to play. */
const fromRdf = (feed: Of<"rdf">, reading: Reading): ReadFeed => ({
  description: plain(feed.description, MOST_SUMMARY, reading.keys),
  episodes: [],
  medium: PODCAST,
  skipped: feed.items?.length ?? 0,
  title: plain(feed.title, MOST_TITLE, reading.keys),
});

const readAs = (
  parsed: ReturnType<typeof parseFeed<string>>,
  reading: Reading
) => {
  if (parsed.format === "rss") {
    return fromRss(parsed.feed, reading);
  }
  if (parsed.format === "atom") {
    return fromAtom(parsed.feed, reading);
  }
  return parsed.format === "json"
    ? fromJson(parsed.feed, reading)
    : fromRdf(parsed.feed, reading);
};

/**
 * The feed's text as this worker keeps it. Throws when it is not a feed. `base` is its address, and
 * `keys` finds what could be the listener's key, for a private feed (keysOf).
 */
export const readFeed = (
  text: string,
  base: string,
  keys?: RegExp
): ReadFeed => {
  const read = readAs(parseFeed(text), { base, keys });
  return { ...read, title: titled(read.title, base) };
};
