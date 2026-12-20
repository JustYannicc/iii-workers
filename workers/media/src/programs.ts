// What yt-dlp is asked in the tools' container: the details of a video or audio, its captions,
// and the file itself. Its failures are sorted into the reasons a caller can branch on.
import { Effect } from "effect";

import { BLOCKED, PROXY_URL } from "../container/guard/proxy.ts";
import { fromJson3, fromVtt } from "./captions.ts";
import type { Track } from "./captions.ts";
import type { Ran } from "./execute.ts";
import { parseObject } from "./json.ts";
import { GUARD_GONE } from "./tools.ts";
import type { Session } from "./tools.ts";
import { Trouble } from "./trouble.ts";

export const WORK = "/work";
const INFO = `${WORK}/info.json`;

// The details are kept in the container as well as printed: the later yt-dlp runs of the same
// read start from that file, which spares each of them a second lookup of the video.
/**
 * Every yt-dlp run is told to go out through the guarded proxy (container/guard), and to fetch
 * streams itself where it can. It still hands some to ffmpeg (an HLS playlist with features its
 * own downloader lacks, RTMP): ffmpeg takes the proxy for http(s) from its environment (argv.ts),
 * and reaches nothing by any other protocol, since the tools' container has no network.
 */
export const GUARDED = ["--proxy", PROXY_URL, "--downloader", "native"];

const DETAILS = `yt-dlp ${GUARDED.join(" ")} --dump-json --skip-download --no-warnings --no-playlist "$1" > ${INFO}; status=$?; cat ${INFO}; exit $status`;

/** The arguments that make yt-dlp work on what `details` found, in place of the link. */
export const FROM_DETAILS = ["--load-info-json", INFO];

// The guard's own refusal, which a tool's error carries as the reason phrase of a 403.
const BLOCKED_BY_GUARD = new RegExp(BLOCKED, "iu");

// A 403 to CONNECT is the guard's alone (a site answers inside the tunnel), and some clients drop
// its phrase: curl_cffi says "CONNECT tunnel failed, response 403".
const TUNNEL_REFUSED = /tunnel (?:connection )?failed[:,]? (?:response )?403/iu;

const NOT_MEDIA =
  /unsupported url|no (?:video|media) (?:formats )?found|no video could be found|unable to extract/iu;
const SITE_ERROR = /http error 5\d\d|service unavailable|bad gateway/iu;
const REFUSED =
  /sign in|not a bot|log ?in|logged[- ]in|credentials|private video|members[- ]only|confirm your age|age[- ]restricted|cookies|rate.?limit|http error 4(?:01|03|29)|forbidden|geo|not available in your country/iu;
const GONE =
  /video unavailable|has been removed|was deleted|does not exist|account .* terminated|http error 4(?:04|10)/iu;

/** Why yt-dlp gave nothing, as the reason a caller can branch on. */
const whyNot = (ran: Ran): Trouble["reason"] => {
  if (ran.timedOut) {
    return "timeout";
  }
  // The way out stopped answering under the tool: nothing the site did.
  if (ran.says === GUARD_GONE) {
    return "unavailable";
  }
  // Before the refusals: a 403 from the guard is an address it would not open, not a sign-in.
  if (BLOCKED_BY_GUARD.test(ran.says) || TUNNEL_REFUSED.test(ran.says)) {
    return "blocked_address";
  }
  if (SITE_ERROR.test(ran.says)) {
    return "failed";
  }
  if (REFUSED.test(ran.says)) {
    return "refused";
  }
  return GONE.test(ran.says) ? "not_found" : "failed";
};

const checked = (
  ran: Ran,
  what: string,
  reasonOf: (ran: Ran) => Trouble["reason"]
): Effect.Effect<Ran, Trouble> =>
  ran.ok
    ? Effect.succeed(ran)
    : Effect.fail(
        new Trouble({ message: `${what}: ${ran.says}`, reason: reasonOf(ran) })
      );

/** yt-dlp's answer, or why the site gave nothing. */
export const fromSite = (ran: Ran, what: string) => checked(ran, what, whyNot);

/** A local program's answer; its failure is the worker's own, never the site's. */
export const fromTool = (ran: Ran, what: string) =>
  checked(ran, what, (failed) => (failed.timedOut ? "timeout" : "failed"));

/**
 * What the site says about the link, as yt-dlp's JSON. For a link not known to be media, a site
 * yt-dlp knows no video or audio on fails with reason not_media.
 */
export const details = (
  session: Session,
  url: string,
  youtube: boolean
): Effect.Effect<Record<string, unknown>, Trouble> =>
  // The link is an argument of the shell, never part of its script.
  session.run("sh", ["-c", DETAILS, "sh", url], { seconds: 150 }).pipe(
    Effect.flatMap((asked): Effect.Effect<Record<string, unknown>, Trouble> => {
      if (!asked.ok && !youtube && NOT_MEDIA.test(asked.says)) {
        return Effect.fail(
          new Trouble({
            message: `There is no video or audio at this link that yt-dlp knows: ${asked.says}`,
            reason: "not_media",
          })
        );
      }
      return fromSite(
        asked,
        youtube
          ? "YouTube did not give this video"
          : "The site did not give this video or audio"
      ).pipe(
        Effect.flatMap((ran) => {
          const parsed = parseObject(ran.stdout);
          return parsed === undefined
            ? Effect.fail(
                new Trouble({
                  message: "yt-dlp gave no details.",
                  reason: "failed",
                })
              )
            : Effect.succeed(parsed);
        })
      );
    })
  );

/** The caption track as segments. Runs after `details`, in the same container. */
export const captions = (session: Session, youtube: boolean, track: Track) =>
  Effect.gen(function* fetchCaptions() {
    // YouTube serves its own timed format; every other site's track is turned into WebVTT.
    const format = youtube
      ? ["--sub-format", "json3"]
      : ["--sub-format", "vtt/best", "--convert-subs", "vtt"];
    yield* session
      .run(
        "yt-dlp",
        [
          ...GUARDED,
          "--skip-download",
          "--no-warnings",
          "--no-playlist",
          track.origin === "written" ? "--write-subs" : "--write-auto-subs",
          "--sub-langs",
          track.code,
          ...format,
          "-o",
          `${WORK}/track`,
          ...FROM_DETAILS,
        ],
        { seconds: 150 }
      )
      .pipe(
        Effect.flatMap((ran) =>
          fromSite(ran, "The captions could not be fetched")
        )
      );
    const listed = yield* session.run(
      "sh",
      ["-c", `ls ${WORK}/track.* 2>/dev/null`],
      {
        seconds: 15,
      }
    );
    const file = listed.stdout
      .split("\n")
      .find((name) => name.endsWith(".json3") || name.endsWith(".vtt"));
    if (file === undefined) {
      return yield* new Trouble({
        message: `The caption track ${track.code} is listed, and nothing came back for it.`,
        reason: "failed",
      });
    }
    const read = yield* session.run("cat", [file], { seconds: 30 });
    const segments = file.endsWith(".json3")
      ? fromJson3(read.stdout)
      : fromVtt(read.stdout);
    if (segments.length === 0) {
      return yield* new Trouble({
        message: `The caption track ${track.code} came back empty.`,
        reason: "failed",
      });
    }
    return segments;
  });

/** The one file a finished download may be: not a part (`download.f137.mp4`), not elsewhere. */
const FINISHED = new RegExp(`^${WORK}/download\\.[a-z0-9]{2,5}$`, "u");

/** A file downloaded into the container, at `path`. */
export interface Downloaded {
  readonly path: string;
  readonly ext: string;
  readonly bytes: number;
}

/**
 * The video, or its audio alone, into the container's /work. Runs after `details`, in the same
 * container. MP4 and M4A are preferred, so most videos merge without being encoded again.
 */
export const fetchFile = (
  session: Session,
  what: "video" | "audio",
  maxHeight: number | null,
  maxMb: number,
  seconds: number
) =>
  Effect.gen(function* downloadFile() {
    const most = Math.floor(maxMb);
    // Formats whose size the site states and that are larger are not taken; yt-dlp then takes
    // a smaller one. Sizes the site does not state pass here and are checked after.
    const fits = `[filesize<?${most}M][filesize_approx<?${most}M]`;
    const choose =
      what === "audio"
        ? ["-f", `ba${fits}/b${fits}`, "-x", "-S", "ext:m4a"]
        : [
            "-f",
            `bv*${fits}+ba${fits}/b${fits}`,
            "-S",
            maxHeight === null ? "ext:mp4:m4a" : `res:${maxHeight},ext:mp4:m4a`,
            "--merge-output-format",
            "mp4/mkv",
          ];
    const tooLarge = (why: string) =>
      new Trouble({
        message: `${why} Files up to ${most} MB are downloaded (setting maxDownloadMb).`,
        reason: "too_large",
      });
    // yt-dlp names the finished file only once it is whole: merged, or its audio taken out.
    // A part it skipped for its size leaves no such line, and no part is ever handed back.
    const ran = yield* session
      .run(
        "yt-dlp",
        [
          ...GUARDED,
          "--no-warnings",
          "--no-playlist",
          "--no-part",
          "--no-progress",
          "-N",
          "8",
          ...choose,
          "--max-filesize",
          `${most}M`,
          "-o",
          `${WORK}/download.%(ext)s`,
          "--print",
          "after_move:filepath",
          "--no-simulate",
          ...FROM_DETAILS,
        ],
        { seconds }
      )
      .pipe(
        Effect.flatMap((done) => fromSite(done, "It could not be downloaded"))
      );
    const named = ran.stdout
      .split("\n")
      .map((line) => line.trim())
      .findLast((line) => line !== "");
    if (named === undefined || !FINISHED.test(named)) {
      return yield* tooLarge(
        "Nothing whole was downloaded: it, or one of its parts, is larger than the limit, or the site gave no file."
      );
    }
    // A regular file, not a link to one: the name is an argument, never part of the script.
    const sized = yield* session.run(
      "sh",
      ["-c", '[ -f "$1" ] && [ ! -L "$1" ] && stat -c %s -- "$1"', "sh", named],
      { seconds: 15 }
    );
    const bytes = Number(sized.stdout.trim());
    if (!sized.ok || !Number.isFinite(bytes)) {
      return yield* new Trouble({
        message: "yt-dlp named a file that is not there.",
        reason: "failed",
      });
    }
    // A stream the site gave no size for is measured here.
    if (bytes > most * 1_048_576) {
      return yield* tooLarge(`It is ${Math.round(bytes / 1_048_576)} MB.`);
    }
    return {
      bytes,
      ext: named.slice(named.lastIndexOf(".") + 1).toLowerCase(),
      path: named,
    } satisfies Downloaded;
  });
