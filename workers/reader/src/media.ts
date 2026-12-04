// A video or audio link as text: the captions where the site has them, and when it has none, the
// audio put into words. The programs are in ./media-programs.ts; this decides between them.
import { Effect } from "effect";

import { chooseTrack, clock, tracksOf, transcript } from "./captions.ts";
import type { Segment, Track } from "./captions.ts";
import type { Kind } from "./contracts.ts";
import { AUDIO_FILES } from "./link.ts";
import { captions, details } from "./media-programs.ts";
import { setKind, stage, step } from "./progress.ts";
import { orNull, plainReading } from "./reading.ts";
import type { Reading } from "./reading.ts";
import { settings } from "./settings.ts";
import { speech } from "./speech.ts";
import { Tools } from "./tools.ts";
import type { Session } from "./tools.ts";
import { Trouble } from "./trouble.ts";

type Details = Record<string, unknown>;

const text = (value: unknown): string | null =>
  typeof value === "string" ? orNull(value) : null;

const publishedOf = (found: Details): string | null => {
  if (typeof found.timestamp === "number") {
    return new Date(found.timestamp * 1000).toISOString();
  }
  const day =
    typeof found.upload_date === "string"
      ? /^(?<y>\d{4})(?<m>\d{2})(?<d>\d{2})$/u.exec(found.upload_date)?.groups
      : undefined;
  return day === undefined ? null : `${day.y}-${day.m}-${day.d}`;
};

const kindOf = (found: Details): Kind =>
  found.vcodec === "none" ||
  (typeof found.ext === "string" &&
    AUDIO_FILES.has(found.ext) &&
    found.height === undefined)
    ? "audio"
    : "video";

/** The words of a video or audio, with where they came from. */
interface Words {
  readonly segments: readonly Segment[];
  readonly language: string | null;
  /** A plain fact about where the words came from. */
  readonly note: string | null;
  /** What limits trust in them. */
  readonly warning: string | null;
  /** The length found while making them, when the site gave none. */
  readonly seconds: number | null;
}

const fromCaptions = (
  session: Session,
  youtube: boolean,
  track: Track,
  spoken: string | null
) =>
  Effect.gen(function* readCaptions() {
    yield* stage("fetching the captions", 10);
    const segments = yield* step(
      "yt-dlp captions",
      captions(session, youtube, track),
      (lines) => `${lines.length} caption lines, track ${track.code}`
    );
    const written = track.origin === "written";
    return {
      language: written
        ? track.code
        : (spoken ?? track.code.replace(/-orig$/u, "")),
      note: written
        ? `The transcript is the captions written for it (${track.code}).`
        : null,
      seconds: null,
      warning: written
        ? null
        : `The transcript is the site's automatic captions (${track.code}): names and rare words may be wrong.`,
      segments,
    } satisfies Words;
  });

/** `why` says why there are no captions to read instead; it opens every message. */
const fromSpeech = (
  session: Session,
  duration: number | null,
  spoken: string | null,
  why: string
) =>
  Effect.gen(function* readSpeech() {
    const current = yield* settings.get;
    if (!current.transcribe) {
      return yield* new Trouble({
        message: `${why} Putting audio into words is switched off (setting transcribe).`,
        reason: "no_text",
      });
    }
    const heard = yield* step(
      "whisper.cpp",
      speech(session, duration),
      (made) =>
        `${made.segments.length} lines from ${made.length === null ? "the audio" : clock(made.length)} by Whisper ${made.model} in ${Math.round(made.ms / 1000)} s`
    ).pipe(
      Effect.mapError(
        (trouble) =>
          new Trouble({
            message: `${why} ${trouble.message}`,
            reason: trouble.reason,
          })
      )
    );
    return {
      language: heard.language ?? spoken,
      note: null,
      seconds: heard.length,
      segments: heard.segments,
      warning: `${why} The transcript was made from the audio by the Whisper "${heard.model}" speech model: names and rare words may be wrong.`,
    } satisfies Words;
  });

/** A video or audio by its title, its maker and its length, as far as they are known. */
const named = (found: Details, duration: number | null): string =>
  [
    `"${text(found.title) ?? "Untitled"}"`,
    text(found.channel) ?? text(found.uploader),
    duration === null ? null : clock(duration),
  ]
    .filter((part) => part !== null)
    .join(", ");

const siteOf = (found: Details, url: string, youtube: boolean) => {
  if (youtube) {
    return "YouTube";
  }
  return found.extractor_key === "Generic"
    ? new URL(url).hostname
    : text(found.extractor_key);
};

const toReading = (
  found: Details,
  words: Words,
  url: string,
  youtube: boolean
): Reading => {
  const said = transcript(words.segments);
  // A plain media file has no page of its own: yt-dlp names where the file was served from.
  const own = youtube || found.extractor_key === "Generic";
  return {
    ...plainReading(
      kindOf(found),
      own ? url : (text(found.webpage_url) ?? url),
      said.text
    ),
    author:
      text(found.channel) ??
      text(found.uploader) ??
      text(found.creator) ??
      text(found.series),
    description: text(found.description)?.slice(0, 5000) ?? null,
    durationSeconds:
      typeof found.duration === "number" ? found.duration : words.seconds,
    language: words.language,
    notes: words.note === null ? [] : [words.note],
    published: publishedOf(found),
    site: siteOf(found, url, youtube),
    timedText: said.timedText,
    title: text(found.title),
    warnings: words.warning === null ? [] : [words.warning],
  };
};

/**
 * Read a video or audio link. `youtube` is true when the link is known to be a YouTube video;
 * for any other link yt-dlp may answer that it knows no media there, which fails with NotMedia.
 */
export const readMedia = (url: string, youtube: boolean) =>
  Effect.gen(function* readMediaLink() {
    const tools = yield* Tools;
    yield* stage("starting the media tools");
    const session = yield* step(
      "media tools",
      tools.session,
      () => "container started"
    );
    yield* stage("asking the site about it", 15);
    const found = yield* step(
      "yt-dlp details",
      details(session, url, youtube),
      (got) => text(got.title) ?? "untitled"
    );
    yield* setKind(kindOf(found));
    const live = found.is_live === true || found.live_status === "is_live";
    if (live || found.live_status === "is_upcoming") {
      return yield* new Trouble({
        message: live
          ? "It is live now: there is nothing to read until it has ended."
          : "It has not started yet.",
        reason: "no_text",
      });
    }
    const duration = typeof found.duration === "number" ? found.duration : null;
    const tracks = tracksOf(found);
    const track = chooseTrack(tracks);
    const heard = (why: string) =>
      fromSpeech(session, duration, tracks.spoken, why);
    const words = yield* (
      track === undefined
        ? heard("It has no captions.")
        : fromCaptions(session, youtube, track, tracks.spoken).pipe(
            // Captions that are listed and cannot be fetched: the words are made from the audio.
            Effect.catchTag("Trouble", (trouble) =>
              heard(
                `It lists captions, and they could not be fetched (${trouble.message}).`
              )
            )
          )
    ).pipe(
      // Without its words, say at least what it is.
      Effect.mapError(
        (trouble) =>
          new Trouble({
            message: `${named(found, duration)}: ${trouble.message}`,
            reason: trouble.reason,
          })
      )
    );
    return toReading(found, words, url, youtube);
  }).pipe(Effect.scoped);
