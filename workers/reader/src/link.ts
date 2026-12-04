// Which way a link is read, decided from the link alone: nothing is fetched and nothing is
// guessed. A page that turns out to be a file or a video is rerouted after it was fetched.
import { createHash } from "node:crypto";

const YOUTUBE = new Set(["youtube.com", "youtube-nocookie.com", "youtu.be"]);
const X = new Set([
  "x.com",
  "twitter.com",
  "fxtwitter.com",
  "fixupx.com",
  "vxtwitter.com",
  "fixvx.com",
  "xcancel.com",
]);
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/u;

interface MediaSite {
  readonly site: string;
  /** Matched against the path and the query together; absent means every link on the site. */
  readonly at?: RegExp;
}

/**
 * Sites whose links are video or audio, each with the part of the address that marks one. A
 * media site that is not here is read as a web page first; the `mediaSites` setting adds more.
 */
const MEDIA_SITES: readonly MediaSite[] = [
  { site: "clips.twitch.tv" },
  { at: /^\/(?:videos\/\d+|[^/]+\/(?:clip|v|video)\/)/u, site: "twitch.tv" },
  { at: /\/\d{6,}/u, site: "vimeo.com" },
  { at: /^\/[^/]+\/[^/?]+/u, site: "soundcloud.com" },
  { site: "on.soundcloud.com" },
  { at: /\/video\/\d+|^\/t\//u, site: "tiktok.com" },
  { site: "vm.tiktok.com" },
  { at: /^\/(?:reels?|tv)\//u, site: "instagram.com" },
  { at: /^\/video\//u, site: "dailymotion.com" },
  { site: "dai.ly" },
  { site: "streamable.com" },
  { at: /^\/(?:share|embed)\//u, site: "loom.com" },
  { at: /\/(?:clips?|videos?)\//u, site: "kick.com" },
  { at: /^\/(?:v[a-z0-9]+-|embed\/)/u, site: "rumble.com" },
  { at: /^\/talks\//u, site: "ted.com" },
  { at: /[?&]i=\d+/u, site: "podcasts.apple.com" },
  { at: /^\/(?:track|album)\//u, site: "bandcamp.com" },
  { site: "v.redd.it" },
  { at: /^\/video\//u, site: "bilibili.com" },
  { at: /^\/(?:watch|reel|[^/]+\/videos)\b/u, site: "facebook.com" },
  { site: "fb.watch" },
  { at: /^\/play\//u, site: "srf.ch" },
  { at: /^\/video\//u, site: "ardmediathek.de" },
  { at: /\/videos\//u, site: "arte.tv" },
];

/** File endings that are audio alone. */
export const AUDIO_FILES = new Set([
  "mp3",
  "m4a",
  "m4b",
  "aac",
  "wav",
  "flac",
  "ogg",
  "oga",
  "opus",
]);

const MEDIA_FILES = new Set([
  ...AUDIO_FILES,
  "mp4",
  "m4v",
  "mov",
  "webm",
  "mkv",
  "m3u8",
]);

/** Sites that only pass a link on. The reader follows them, three steps at most. */
const SHORTENERS = new Set([
  "t.co",
  "bit.ly",
  "tinyurl.com",
  "buff.ly",
  "ow.ly",
  "is.gd",
  "lnkd.in",
  "dlvr.it",
]);

const bare = (host: string) =>
  host.toLowerCase().replace(/^(?:www|m|mobile|music)\./u, "");
const on = (host: string, site: string) =>
  host === site || host.endsWith(`.${site}`);

/**
 * A web address written without its "https://": it has a path, or starts with "www.". A bare
 * name with a dot in it is left alone, because "node.js" is not a site.
 */
const BARE_ADDRESS =
  /^(?:www\.[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}(?:\/\S*)?|[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}\/\S*)$/iu;

/** The link as a URL, or undefined when it is not an http(s) address. */
export const parseLink = (given: string): URL | undefined => {
  const text = given.trim();
  let candidate: string | undefined;
  if (/^https?:\/\//iu.test(text)) {
    candidate = text;
  } else if (BARE_ADDRESS.test(text)) {
    candidate = `https://${text}`;
  }
  if (candidate === undefined || !URL.canParse(candidate)) {
    return undefined;
  }
  const url = new URL(candidate);
  // What comes after # never reaches the site.
  url.hash = "";
  return url;
};

export const isShortener = (url: URL): boolean =>
  SHORTENERS.has(bare(url.hostname));

/** The video a YouTube link points at; undefined for a channel, a playlist or a search. */
const youtubeId = (url: URL): string | undefined => {
  const host = bare(url.hostname);
  if (!YOUTUBE.has(host)) {
    return undefined;
  }
  const parts = url.pathname.split("/").filter((part) => part !== "");
  const [first, second] = parts;
  let id: string | null | undefined;
  if (host === "youtu.be") {
    id = first;
  } else if (first === "watch") {
    id = url.searchParams.get("v");
  } else if (["shorts", "live", "embed", "v"].includes(first ?? "")) {
    id = second;
  }
  return typeof id === "string" && VIDEO_ID.test(id) ? id : undefined;
};

/** The post an X link points at, by its number. */
const postId = (url: URL): string | undefined => {
  const host = bare(url.hostname);
  if (!X.has(host) && !host.startsWith("nitter.")) {
    return undefined;
  }
  return /\/status(?:es)?\/(?<id>\d{1,19})/u.exec(url.pathname)?.groups?.id;
};

const isMedia = (url: URL, more: readonly string[] = []): boolean => {
  const host = bare(url.hostname);
  const at = url.pathname + url.search;
  if (
    MEDIA_SITES.some(
      (each) =>
        on(host, each.site) && (each.at === undefined || each.at.test(at))
    ) ||
    more.some((site) => on(host, bare(site.trim())))
  ) {
    return true;
  }
  const ending = /\.(?<ending>[a-z0-9]{2,4})$/iu
    .exec(url.pathname)
    ?.groups?.ending?.toLowerCase();
  return ending !== undefined && MEDIA_FILES.has(ending);
};

export type Route =
  | { readonly way: "youtube"; readonly url: URL; readonly video: string }
  | { readonly way: "media"; readonly url: URL }
  | { readonly way: "post"; readonly url: URL; readonly post: string }
  | { readonly way: "web"; readonly url: URL };

/** Which way the link is read. `mediaSites` is the setting of the same name. */
export const route = (url: URL, mediaSites: readonly string[] = []): Route => {
  const video = youtubeId(url);
  if (video !== undefined) {
    return {
      url: new URL(`https://www.youtube.com/watch?v=${video}`),
      video,
      way: "youtube",
    };
  }
  const post = postId(url);
  if (post !== undefined) {
    return { post, url, way: "post" };
  }
  return isMedia(url, mediaSites) ? { url, way: "media" } : { url, way: "web" };
};

/**
 * What a read is kept under: the video or the post where the link names one, so every spelling
 * of the same video is one read, and the address otherwise.
 */
export const subjectOf = (to: Route): string => {
  if (to.way === "youtube") {
    return `youtube:${to.video}`;
  }
  return to.way === "post" ? `post:${to.post}` : to.url.href;
};

/** The id of a read: short, stable for a subject, safe as a file name. */
export const readingId = (subject: string): string =>
  createHash("sha256").update(subject).digest("hex").slice(0, 20);
