// The work of each job: ask the site about a link, fetch its captions, put its speech into
// words, download its file. Moved from reader's media.ts; the programs are in
// ./programs.ts and ./speech.ts, and this decides between them.
import { lstat, mkdir, rm } from "node:fs/promises";
import path from "node:path";

import { Effect } from "effect";

import { chooseTrack, clock, tracksOf } from "./captions.ts";
import type { Track } from "./captions.ts";
import type { Details, Segment, StoredFile } from "./contracts.ts";
import { Host } from "./host.ts";
import { orNull } from "./json.ts";
import { captions, details, fetchFile } from "./programs.ts";
import { stage, step } from "./progress.ts";
import { follow } from "./redirects.ts";
import { settings } from "./settings.ts";
import { INPUT, speech } from "./speech.ts";
import { DOWNLOADS, Storage } from "./storage.ts";
import { Tools } from "./tools.ts";
import type { Session } from "./tools.ts";
import { Trouble } from "./trouble.ts";
import { trackCode } from "./warnings.ts";

type Found = Record<string, unknown>;

const AUDIO_FILES = new Set([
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

const text = (value: unknown): string | null =>
  typeof value === "string" ? orNull(value) : null;

const YOUTUBE =
  /^(?:www\.|m\.|music\.)?(?:youtube\.com|youtube-nocookie\.com|youtu\.be)$/u;
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/u;

/** The video a YouTube link points at; undefined for anything else. */
export const youtubeId = (url: URL): string | undefined => {
  const host = url.hostname.toLowerCase();
  if (!YOUTUBE.test(host)) {
    return undefined;
  }
  const [first, second] = url.pathname.split("/").filter((part) => part !== "");
  let id: string | null | undefined;
  if (host.endsWith("youtu.be")) {
    id = first;
  } else if (first === "watch") {
    id = url.searchParams.get("v");
  } else if (["shorts", "live", "embed", "v"].includes(first ?? "")) {
    id = second;
  }
  return typeof id === "string" && VIDEO_ID.test(id) ? id : undefined;
};

/** The link as a URL, or a failure that says it is not one. */
export const parseLink = (given: string): Effect.Effect<URL, Trouble> => {
  const trimmed = given.trim();
  if (!/^https?:\/\//iu.test(trimmed) || !URL.canParse(trimmed)) {
    return Effect.fail(
      new Trouble({
        message: "This is not a web link. Give one http(s) address.",
        reason: "not_a_link",
      })
    );
  }
  const url = new URL(trimmed);
  url.hash = "";
  return Effect.succeed(url);
};

/** What a job is kept under: every spelling of one YouTube video is the same subject. */
export const subjectOf = (url: URL): string => {
  const video = youtubeId(url);
  return video === undefined ? url.href : `youtube:${video}`;
};

const publishedOf = (found: Found): string | null => {
  if (typeof found.timestamp === "number") {
    return new Date(found.timestamp * 1000).toISOString();
  }
  const day =
    typeof found.upload_date === "string"
      ? /^(?<y>\d{4})(?<m>\d{2})(?<d>\d{2})$/u.exec(found.upload_date)?.groups
      : undefined;
  return day === undefined ? null : `${day.y}-${day.m}-${day.d}`;
};

const kindOf = (found: Found): Details["kind"] =>
  found.vcodec === "none" ||
  (typeof found.ext === "string" &&
    AUDIO_FILES.has(found.ext) &&
    found.height === undefined)
    ? "audio"
    : "video";

const siteOf = (found: Found, url: string, youtube: boolean) => {
  if (youtube) {
    return "YouTube";
  }
  return found.extractor_key === "Generic"
    ? new URL(url).hostname
    : text(found.extractor_key);
};

/** yt-dlp's answer as the details a caller gets. */
const detailsOf = (found: Found, url: URL): Details => {
  const youtube = youtubeId(url) !== undefined;
  const tracks = tracksOf(found);
  // A plain media file has no page of its own: yt-dlp names where the file was served from.
  const own = youtube || found.extractor_key === "Generic";
  let live: Details["live"] = "no";
  if (found.is_live === true || found.live_status === "is_live") {
    live = "live";
  } else if (found.live_status === "is_upcoming") {
    live = "upcoming";
  }
  return {
    author:
      text(found.channel) ??
      text(found.uploader) ??
      text(found.creator) ??
      text(found.series),
    captions: { automatic: tracks.automatic, written: tracks.written },
    description: text(found.description)?.slice(0, 5000) ?? null,
    duration_seconds:
      typeof found.duration === "number" ? found.duration : null,
    kind: kindOf(found),
    language: tracks.spoken,
    live,
    published: publishedOf(found),
    site: siteOf(found, url.href, youtube),
    thumbnail: text(found.thumbnail),
    title: text(found.title),
    url: own ? url.href : (text(found.webpage_url) ?? url.href),
  };
};

/** A video or audio by its title, its maker and its length, as far as they are known. */
const named = (found: Details): string =>
  [
    `"${found.title ?? "Untitled"}"`,
    found.author,
    found.duration_seconds === null ? null : clock(found.duration_seconds),
  ]
    .filter((part) => part !== null)
    .join(", ");

/** Without its words or its file, a failure at least says what it is. */
const sayingWhat =
  (found: Details) =>
  (trouble: Trouble): Trouble =>
    new Trouble({
      message: `${named(found)}: ${trouble.message}`,
      reason: trouble.reason,
    });

/**
 * A container, the link checked, and what the site says about it. The link's redirects are
 * followed and every address on the way checked first; the tools then get the link as given, since
 * a site may answer a HEAD with a consent or sign-in page its tools get past. `strict` refuses
 * private addresses even on a host that allows them: a caller can only tighten the guard.
 */
const opened = (given: URL, strict = false) =>
  Effect.gen(function* openLink() {
    const host = yield* Host;
    const tools = yield* Tools;
    yield* stage("checking the address", 2);
    // One rule for the worker's own check and for the guard every tool goes out through.
    const allowPrivate = host.allowPrivateAddresses && !strict;
    yield* follow(given, allowPrivate);
    const url = given;
    yield* stage("starting the media tools");
    const session = yield* step(
      "media tools",
      tools.session({ allowPrivate }),
      () => "container started"
    );
    yield* stage("asking the site about it", 15);
    const found = yield* step(
      "yt-dlp details",
      details(session, url.href, youtubeId(url) !== undefined),
      // Steps go on wide events: what the site said stays out, title included.
      () => "found"
    );
    return { found: detailsOf(found, url), raw: found, session };
  });

/** Nothing can be had of what has not happened yet. */
const notLive = (found: Details) =>
  found.live === "no"
    ? Effect.void
    : Effect.fail(
        new Trouble({
          message:
            found.live === "live"
              ? `${named(found)}: it is live now. There is nothing to fetch until it has ended.`
              : `${named(found)}: it has not started yet.`,
          reason: "no_text",
        })
      );

export const detailsWork = (url: URL) =>
  opened(url).pipe(
    Effect.map(({ found }) => found),
    Effect.scoped
  );

export const captionsWork = (url: URL, language: string | null) =>
  Effect.gen(function* captionsOfLink() {
    const { found, raw, session } = yield* opened(url);
    yield* notLive(found);
    const track = chooseTrack(tracksOf(raw), language);
    if (track === undefined) {
      return yield* new Trouble({
        message: `${named(found)}: it has no captions.`,
        reason: "no_captions",
      });
    }
    yield* stage("fetching the captions", 10);
    const segments = yield* step(
      "yt-dlp captions",
      captions(session, youtubeId(url) !== undefined, track),
      (lines) => `${lines.length} caption lines, track ${track.code}`
    ).pipe(Effect.mapError(sayingWhat(found)));
    return { found, segments, track };
  }).pipe(Effect.scoped);

/** Where the words of a video or audio came from, and what limits trust in them. */
export interface Words {
  readonly segments: readonly Segment[];
  readonly source: "captions" | "automatic_captions" | "speech";
  readonly track: Track | null;
  readonly model: string | null;
  readonly language: string | null;
  readonly notes: readonly string[];
  readonly warnings: readonly string[];
}

/** `why` says why there are no captions to read instead; it opens every message. */
const fromSpeech = (
  session: Session,
  duration: number | null,
  asked: string | null,
  spoken: string | null,
  why: string,
  fetch: boolean
) =>
  Effect.gen(function* readSpeech() {
    const current = yield* settings.get;
    if (!current.speech) {
      return yield* new Trouble({
        message: `${why} Putting audio into words is switched off (setting speech).`,
        reason: "no_captions",
      });
    }
    const heard = yield* step(
      "whisper.cpp",
      speech(session, duration, { fetch, language: asked }),
      (made) =>
        `${made.segments.length} lines from ${made.length === null ? "the audio" : clock(made.length)} by Whisper ${made.model} in ${Math.round(made.ms / 1000)} s`
    ).pipe(
      Effect.mapError(
        (trouble) =>
          new Trouble({
            message: why === "" ? trouble.message : `${why} ${trouble.message}`,
            reason: trouble.reason,
          })
      )
    );
    return {
      language: heard.language ?? spoken,
      model: heard.model,
      notes: [],
      segments: heard.segments,
      source: "speech",
      track: null,
      warnings: [
        `${why === "" ? "" : `${why} `}The transcript was made from the audio by the Whisper "${heard.model}" speech model: names and rare words may be wrong.`,
      ],
    } satisfies Words;
  });

export const transcriptWork = (
  url: URL,
  language: string | null,
  strict = false
) =>
  Effect.gen(function* transcriptOfLink() {
    const { found, raw, session } = yield* opened(url, strict);
    yield* notLive(found);
    const tracks = tracksOf(raw);
    const track = chooseTrack(tracks, language);
    // The model is told the language only when the caller names one: a site's own tag is often
    // not a code the model knows, and the model finds the language out well by itself.
    const heard = (why: string) =>
      fromSpeech(
        session,
        found.duration_seconds,
        language,
        tracks.spoken,
        why,
        true
      );
    const fromTrack = (chosen: Track) =>
      Effect.gen(function* readCaptions() {
        yield* stage("fetching the captions", 10);
        const segments = yield* step(
          "yt-dlp captions",
          captions(session, youtubeId(url) !== undefined, chosen),
          (lines) => `${lines.length} caption lines, track ${chosen.code}`
        );
        const written = chosen.origin === "written";
        // The site names its tracks: only a language code is said in a note or a warning.
        const code = trackCode(chosen.code);
        const codeSaid = code === null ? "" : ` (${code})`;
        return {
          language: written
            ? chosen.code
            : (tracks.spoken ?? chosen.code.replace(/-orig$/u, "")),
          model: null,
          notes: written
            ? [`The transcript is the captions written for it${codeSaid}.`]
            : [],
          segments,
          source: written ? "captions" : "automatic_captions",
          track: chosen,
          warnings: written
            ? []
            : [
                `The transcript is the site's automatic captions${codeSaid}: names and rare words may be wrong.`,
              ],
        } satisfies Words;
      });
    const words: Words = yield* (
      track === undefined
        ? heard("It has no captions.")
        : fromTrack(track).pipe(
            // Captions that are listed and cannot be fetched: the words are made from the audio. The
            // site's or yt-dlp's own words go onto the job's wide event, not into a warning, which
            // reaches whoever reads the transcript.
            Effect.catchTag("Trouble", (trouble) =>
              Effect.logWarning("captions could not be fetched", {
                reason: trouble.reason,
              }).pipe(
                Effect.andThen(
                  heard("It lists captions, and they could not be fetched.")
                )
              )
            )
          )
    ).pipe(Effect.mapError(sayingWhat(found)));
    return { found, words };
  }).pipe(Effect.scoped);

/** A scratch folder on this host for one job, removed with the scope. */
const scratch = (id: string) =>
  Effect.gen(function* makeScratch() {
    const host = yield* Host;
    const folder = path.resolve(host.dataDir, "passing", id);
    yield* Effect.acquireRelease(
      Effect.promise(async () => {
        await rm(folder, { force: true, recursive: true });
        await mkdir(folder, { recursive: true });
      }),
      () =>
        Effect.promise(async () => {
          await rm(folder, { force: true, recursive: true });
        })
    );
    return folder;
  });

export const fileTranscriptWork = (
  id: string,
  file: StoredFile,
  language: string | null
) =>
  Effect.gen(function* transcriptOfFile() {
    const tools = yield* Tools;
    const storage = yield* Storage;
    const current = yield* settings.get;
    const folder = yield* scratch(id);
    const local = path.join(folder, "input");
    yield* stage("fetching the stored file");
    const stored = yield* step(
      "storage",
      storage.download({
        bucket: file.bucket,
        key: file.key,
        maxBytes: current.maxDownloadMb * 1_048_576,
        path: local,
      }),
      (got) => `${Math.round(got.size / 1024)} KB, ${got.contentType}`
    );
    yield* stage("starting the media tools");
    // A stored file is copied in: nothing in this job has a site to reach.
    const session = yield* step(
      "media tools",
      tools.session("nothing"),
      () => "container started"
    );
    const seconds = Math.max(120, Math.ceil(stored.size / 10_000_000));
    yield* step(
      "copy in",
      session.copy("in", local, INPUT, seconds).pipe(
        Effect.flatMap((ran) =>
          ran.ok
            ? Effect.void
            : Effect.fail(
                new Trouble({
                  message: `The file could not be copied into the container: ${ran.says}`,
                  reason: "failed",
                })
              )
        )
      ),
      () => "copied into the container"
    );
    const words: Words = yield* fromSpeech(
      session,
      null,
      language,
      null,
      "",
      false
    );
    return { found: null, words };
  }).pipe(Effect.scoped);

const CONTENT_TYPES: Record<string, string> = {
  aac: "audio/aac",
  flac: "audio/flac",
  m4a: "audio/mp4",
  mkv: "video/x-matroska",
  mov: "video/quicktime",
  mp3: "audio/mpeg",
  mp4: "video/mp4",
  ogg: "audio/ogg",
  opus: "audio/ogg",
  wav: "audio/wav",
  webm: "video/webm",
};

const GRAPHEMES = new Intl.Segmenter("en", { granularity: "grapheme" });

/** A file name made of the title: no path separators, no control characters. */
const fileName = (title: string | null, ext: string) => {
  const base = (title ?? "")
    // oxlint-disable-next-line no-control-regex -- control characters are what is removed
    .replaceAll(/[/\\\u0000-\u001F\u007F]+/gu, " ")
    .replaceAll(/\s+/gu, " ")
    .trim();
  // Cut by what a reader sees as characters, never inside one: half an emoji is not valid
  // JSON for the storage worker.
  const cut =
    Array.from(GRAPHEMES.segment(base), (each) => each.segment)
      .slice(0, 120)
      .join("") || "download";
  return `${cut}.${ext}`;
};

export const downloadWork = (
  id: string,
  url: URL,
  what: "video" | "audio",
  maxHeight: number | null
) =>
  Effect.gen(function* downloadOfLink() {
    const storage = yield* Storage;
    const current = yield* settings.get;
    const { found, session } = yield* opened(url);
    yield* notLive(found);
    const folder = yield* scratch(id);
    const seconds = Math.ceil(current.timeoutMinutes * 60);
    yield* stage(`downloading the ${what}`);
    const got = yield* step(
      "yt-dlp download",
      fetchFile(session, what, maxHeight, current.maxDownloadMb, seconds),
      (file) => `${Math.round(file.bytes / 1_048_576)} MB, ${file.ext}`
    ).pipe(Effect.mapError(sayingWhat(found)));
    const name = fileName(found.title, got.ext);
    const local = path.join(folder, `download.${got.ext}`);
    yield* stage("taking the file out of the container");
    yield* step(
      "copy out",
      session.copy("out", local, got.path, seconds).pipe(
        Effect.flatMap((ran) =>
          ran.ok
            ? Effect.void
            : Effect.fail(
                new Trouble({
                  message: `The file could not be taken out of the container: ${ran.says}`,
                  reason: "failed",
                })
              )
        )
      ),
      () => "copied out"
    );
    // What the container hands out is a regular file, never a link: a link would point the
    // upload at a file of this host's.
    const copied = yield* Effect.tryPromise({
      catch: () =>
        new Trouble({
          message: "Nothing came out of the container.",
          reason: "failed",
        }),
      try: async () => await lstat(local),
    });
    if (!copied.isFile()) {
      return yield* new Trouble({
        message: "What came out of the container is not a plain file.",
        reason: "failed",
      });
    }
    const contentType = CONTENT_TYPES[got.ext] ?? "application/octet-stream";
    const file = { bucket: current.bucket, key: `${DOWNLOADS}${id}/${name}` };
    yield* stage("putting it into storage");
    yield* step(
      "storage",
      storage.upload({ ...file, contentType, path: local }),
      () => `${file.bucket}/${file.key}`
    );
    return { bytes: got.bytes, contentType, file, found, name };
  }).pipe(Effect.scoped);
